"""デバイス操作・状態取得・電力集計"""
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

from django.db import transaction
from django.utils import timezone

from . import SwitchBot
from .models import DailyPowerConsumption, Device, OperationLog, SmartHomeSetting

# 画面のボタンが送るコマンド名と、その説明（履歴表示・登録ヒントに使う）
COMMAND_LABELS = {
    "light": {
        "ON": "電源 ON",
        "OFF": "電源 OFF",
        "bright-up": "明るく",
        "bright-down": "暗く",
        "temperature-worm": "暖色",
        "temperature-cold": "寒色",
        "other\\scene": "シーン切替",
        "other\\night-light": "常夜灯",
        "other\\timer-30": "30分切タイマー",
    },
    "light_detail": {
        "ON": "電源 ON",
        "OFF": "電源 OFF",
        "bright-set": "明るさ",
        "temperature-set": "色温度",
        "color-set": "色",
    },
    "aircon": {"AirC_set_all": "エアコン設定"},
    "tv": {
        "ON": "電源 ON",
        "OFF": "電源 OFF",
        "tv_up": "上",
        "tv_down": "下",
        "tv_left": "左",
        "tv_right": "右",
        "tv_enter": "決定",
        "tv_tv": "TV",
        "tv_back": "戻る",
        "tv_vol-up": "音量＋",
        "tv_vol-down": "音量－",
        "tv_ch-up": "選局▲",
        "tv_ch-down": "選局▼",
        "tv_epg": "番組表",
        "tv_rec-reserve": "録画予約",
        "tv_rec-list": "録画一覧",
        **{f"tv_ch-{n}": f"{n}チャンネル" for n in range(1, 10)},
    },
    "concent": {"ON": "電源 ON", "OFF": "電源 OFF"},
    "PC": {"ON": "電源 ON", "OFF": "電源 OFF"},
    "remote": {"ON": "電源 ON", "OFF": "電源 OFF"},
}

# 未登録でも動く標準コマンド（DBに同名の登録があればそちらを優先）
STANDARD_COMMANDS = {
    "light_detail": {
        "ON": "turnOn",
        "OFF": "turnOff",
        "bright-set": "setBrightness",
        "temperature-set": "setColorTemperature",
        "color-set": "setColor",
    },
    "concent": {"ON": "turnOn", "OFF": "turnOff"},
    "aircon": {"AirC_set_all": "setAll"},
}

# 管理画面のガイドに載っていた別名でも動くようにする
COMMAND_ALIASES = {
    "temperature-worm": "other\\worm",
    "temperature-cold": "other\\cold",
    "other\\night-light": "other\\night-loght",
}

STATUS_MESSAGES = {
    151: "デバイスの種類が違います",
    152: "デバイスが見つかりません",
    160: "対応していないコマンドです",
    161: "デバイスがオフラインです",
    171: "ハブがオフラインです",
    190: "デバイス内部エラー、またはコマンドの形式が違います",
}

AIRCON_MODES = {1: "自動", 2: "冷房", 3: "除湿", 4: "送風", 5: "暖房"}
AIRCON_FANS = {1: "自動", 2: "弱", 3: "中", 4: "強"}

# これより間隔が空いた計測どうしは、間の電力が分からないので積算しない
MAX_SAMPLE_GAP = timedelta(minutes=15)


# ─────────────────────────────────────────
# 操作
# ─────────────────────────────────────────

def resolve_command(device, name):
    """コマンド名 → (command, command_type, 既定parameter)。無ければ None"""
    for key in (name, COMMAND_ALIASES.get(name)):
        cmd = device.commands.filter(name=key).first() if key else None
        if cmd:
            return cmd.command, cmd.command_type or "command", cmd.parameter
    standard = STANDARD_COMMANDS.get(device.device_type, {}).get(name)
    return (standard, "command", "default") if standard else None


def result_message(result):
    """SwitchBotの応答 → (成功か, 失敗理由)"""
    if not isinstance(result, dict):
        return False, "SwitchBotから不正な応答がありました"
    code = result.get("statusCode")
    if code == 100:
        return True, ""
    if code in STATUS_MESSAGES:
        return False, STATUS_MESSAGES[code]
    message = str(result.get("message") or f"エラーコード {code}")
    if "nauthorized" in message:
        message = "SwitchBotの認証に失敗しました（トークン、または1日の上限回数）"
    return False, message


def call_api(device, resolved, parameter=None):
    """API送信だけを行う（DBに触らないのでスレッドから呼べる）"""
    command, command_type, default_parameter = resolved
    value = default_parameter if parameter is None else parameter
    if isinstance(value, str) and re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
        value = ":".join(str(int(value[i:i + 2], 16)) for i in (1, 3, 5))
    try:
        result = SwitchBot.send_switchbot_command(device.device_id, command, value, command_type)
    except Exception as e:
        return False, f"通信エラー（{type(e).__name__}）"
    return result_message(result)


def write_log(device, action, ok, message="", **details):
    OperationLog.objects.create(
        device=device, action=action[:200], success=ok, message=message[:200], details=details
    )


def send_named(device, name, parameter=None):
    resolved = resolve_command(device, name)
    if not resolved:
        return False, f"コマンド「{name}」が未登録です（デバイス画面で登録してください）"
    return call_api(device, resolved, parameter)


def parse_aircon(parameter):
    match = re.fullmatch(r"(\d{1,2}),([1-5]),([1-4]),(on|off)", parameter or "")
    if not match or not 16 <= int(match[1]) <= 30:
        raise ValueError("エアコンの設定値が正しくありません")
    return {"temp": int(match[1]), "mode": int(match[2]), "fan": int(match[3]), "power": match[4]}


def aircon_parameter(state):
    return f"{state['temp']},{state['mode']},{state['fan']},{state['power']}"


def operate_aircon(device, parameter):
    new = parse_aircon(parameter)
    label = (
        f"{new['temp']}°C / {AIRCON_MODES[new['mode']]} / 風量{AIRCON_FANS[new['fan']]}"
        if new["power"] == "on" else "電源 OFF"
    )
    # OFF中の設定変更は覚えるだけ。送るとOFF信号になってしまう
    if new["power"] == "off" and device.get_aircon_state()["power"] == "off":
        save_state(device, new)
        return True, "設定を保存しました（次にONにしたとき使います）"

    ok, message = send_named(device, "AirC_set_all", aircon_parameter(new))
    if ok:
        save_state(device, new)
    write_log(device, label, ok, message, parameter=parameter)
    return ok, message


def reset_light(device):
    """リセット：設定してあるデフォルト状態を送信する"""
    default = device.get_light_default()
    steps = [("bright-set", str(default["brightness"]))]
    if default["mode"] == "color":
        steps.append(("color-set", default["color"]))
    else:
        steps.append(("temperature-set", str(default["temp"])))

    ok, message = True, ""
    for name, value in steps:
        ok, message = send_named(device, name, value)
        if not ok:
            break
    write_log(device, "デフォルト状態に戻す", ok, message, steps=steps)
    return ok, message


def operate(device, name, parameter=None):
    """画面からの1操作を実行し、履歴に残す。戻り値は (成功か, メッセージ)"""
    if device.device_type == "aircon":
        ok, message = operate_aircon(device, parameter)
    elif name == "light-reset":
        ok, message = reset_light(device)
    else:
        ok, message = send_named(device, name, parameter)
        label = COMMAND_LABELS.get(device.device_type, {}).get(name, name)
        unit = {"bright-set": "%", "temperature-set": "K"}.get(name, "")
        action = f"{label}: {parameter}{unit}" if parameter else label
        write_log(device, action, ok, message, command=name, parameter=parameter)

    # 家の中から操作した＝帰宅しているので、外出モードは解除する
    if ok:
        SmartHomeSetting.objects.filter(pk=1, away_mode=True).update(away_mode=False)
    return ok, message


def save_state(device, values):
    device.state = {**(device.state or {}), **values}
    device.save(update_fields=["state"])


def away_targets():
    # PCはSwitchBotで操作していないので対象外
    return Device.objects.filter(away_off=True).exclude(device_type="PC").order_by("id")


def start_away():
    """対象デバイスをまとめてOFF。戻り値は [(device, 成功か, メッセージ)]"""
    jobs = []
    for device in away_targets():
        parameter, name = None, "OFF"
        if device.device_type == "aircon":
            name = "AirC_set_all"
            parameter = aircon_parameter({**device.get_aircon_state(), "power": "off"})
        jobs.append((device, resolve_command(device, name), parameter))

    def run(job):
        device, resolved, parameter = job
        if not resolved:
            return False, "コマンド「OFF」が未登録です"
        return call_api(device, resolved, parameter)

    if not jobs:
        return []
    with ThreadPoolExecutor(max_workers=8) as pool:
        outcomes = list(pool.map(run, jobs))

    results = []
    for (device, _, _), (ok, message) in zip(jobs, outcomes):
        if ok and device.device_type == "aircon":
            save_state(device, {**device.get_aircon_state(), "power": "off"})
        write_log(device, "外出モード: OFF", ok, message)
        results.append((device, ok, message))
    return results


# ─────────────────────────────────────────
# 状態取得
# ─────────────────────────────────────────

def has_status(device):
    """赤外線リモコン（02-で始まるID）や仮のIDは、APIで状態を取得できない"""
    device_id = device.device_id
    return bool(device_id) and device_id.isascii() and not device_id.startswith("02-")


def fetch_statuses(devices):
    """状態をまとめて並列取得し、プラグの電力も記録する"""
    devices = [d for d in devices if has_status(d)]
    if not devices:
        return {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        statuses = list(pool.map(SwitchBot.fetch_status_safe, [d.device_id for d in devices]))
    for device, status in zip(devices, statuses):
        if device.device_type == "concent" and status.get("statusCode") == 100:
            record_power(device, status.get("body") or {})
    return {d.device_id: s for d, s in zip(devices, statuses)}


def climate_from(setting, statuses):
    """設定した取得元デバイスの室温・湿度"""
    device = setting.climate_device
    if not device:
        return None
    body = (statuses.get(device.device_id) or {}).get("body") or {}
    return {"temperature": body.get("temperature"), "humidity": body.get("humidity")}


# ─────────────────────────────────────────
# 電力
# ─────────────────────────────────────────

def record_power(device, body, now=None):
    """
    現在の消費電力(W)を、前回計測からの経過時間で積算する。
    APIの electricityOfDay は「使用した分数」で電力量ではないため使わない。
    """
    if body.get("weight") is None:
        return
    now = timezone.localtime(now)
    watts = float(body["weight"])

    with transaction.atomic():
        device = Device.objects.get(pk=device.pk)
        state = device.state or {}
        previous_at = state.get("sampled_at")
        if previous_at:
            elapsed = now - datetime.fromisoformat(previous_at)
            if timedelta(0) < elapsed <= MAX_SAMPLE_GAP:
                average = (float(state.get("watts", watts)) + watts) / 2
                kwh = average * elapsed.total_seconds() / 3_600_000
                record, _ = DailyPowerConsumption.objects.get_or_create(
                    device=device, date=now.date(), defaults={"power_kwh": 0}
                )
                hourly = list(record.hourly) or [0] * 24
                hourly[now.hour] += kwh
                record.hourly = hourly
                record.power_kwh = sum(hourly)
                record.save(update_fields=["hourly", "power_kwh"])
        save_state(device, {"watts": watts, "sampled_at": now.isoformat()})


def power_summary():
    today = timezone.localdate()
    records = [
        r for r in DailyPowerConsumption.objects.filter(
            date__year=today.year, date__month=today.month
        ).select_related("device")
        if r.hourly
    ]
    todays = [r for r in records if r.date == today]
    return {
        "today": round(sum(r.power_kwh for r in todays), 2),
        "month": round(sum(r.power_kwh for r in records), 2),
        "hourly": [round(sum(r.hourly[h] for r in todays), 4) for h in range(24)],
        "devices": {
            r.device.device_id: {"today": round(r.power_kwh, 2), "hourly": [round(v, 4) for v in r.hourly]}
            for r in todays
        },
    }
