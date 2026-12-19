import json
from pathlib import Path

from django.contrib import messages
from django.db import transaction
from django.http import JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.views.decorators.http import (
    require_GET,
    require_http_methods,
    require_POST,
)

from . import SwitchBot, services
from .access import staff_only
from .forms import CardForm, CommandFormSet, DeviceForm
from .models import Card, Device, OperationLog, ScreenSaverMedia, SmartHomeSetting


# =========================================
# ホーム
# =========================================

@staff_only
def home(request):
    if request.method == "POST":
        return operate_device(request)

    cards = []
    for card in Card.objects.filter(visible=True).select_related("device").order_by("y", "x"):
        device = card.device
        cards.append({
            "x": card.x,
            "y": card.y,
            "width": card.width,
            "height": card.height,
            "type": device.device_type,
            "device_id": device.device_id,
            "title": card.title,
            "sub_title": card.sub_title,
            "light_default": json.dumps(device.get_light_default()),
            "aircon_state": json.dumps(device.get_aircon_state()),
        })

    screensaver_media = [
        {"id": m.id, "title": m.title, "type": m.media_type, "duration": m.duration, "url": m.file.url}
        for m in ScreenSaverMedia.objects.filter(is_active=True)
    ]
    setting = SmartHomeSetting.load()

    return render(request, "smarthome/home.html", {
        "remotes": cards,
        "screensaver_media": screensaver_media,
        "setting": setting,
        "away_count": services.away_targets().count(),
        "power": services.power_summary(),
        "debug_panel": "debug" in request.GET,
    })


def operate_device(request):
    """カードのボタン操作を1件実行する"""
    device = Device.objects.filter(device_id=request.POST.get("device_id")).first()
    if not device:
        return JsonResponse({"status": "error", "message": "デバイスが見つかりません"}, status=404)
    try:
        ok, message = services.operate(
            device, request.POST.get("command_name", ""), request.POST.get("parameter")
        )
    except ValueError as e:
        return JsonResponse({"status": "error", "message": str(e)}, status=400)

    data = {
        "status": "success" if ok else "error",
        "message": message,
        "away_mode": SmartHomeSetting.load().away_mode,
    }
    if device.device_type == "aircon":
        data["aircon_state"] = device.get_aircon_state()
    return JsonResponse(data)


@staff_only
@require_GET
def get_all_devices_status_view(request):
    """全デバイスの状態・室温・電力をまとめて返す（?all=1 でホームに無い機器も含む）"""
    setting = SmartHomeSetting.load()
    devices = Device.objects.all()
    if "all" not in request.GET:
        devices = devices.filter(card__visible=True) | devices.filter(pk=setting.climate_device_id)
        devices = devices.distinct()

    statuses = services.fetch_statuses(devices)
    return JsonResponse({
        "devices": statuses,
        "climate": services.climate_from(setting, statuses),
        "power": services.power_summary(),
    })


@staff_only
@require_POST
def away_mode(request):
    """外出モードの開始（対象をまとめてOFF）と解除"""
    setting = SmartHomeSetting.load()

    if request.POST.get("on") != "1":
        setting.away_mode = False
        setting.save(update_fields=["away_mode"])
        return JsonResponse({"status": "success", "away_mode": False, "message": "外出モードを解除しました"})

    results = services.start_away()
    if not results:
        return JsonResponse({
            "status": "error", "away_mode": setting.away_mode,
            "message": "外出モードの対象がありません（デバイス画面で選んでください）",
        })

    failed = [f"{device.name}（{message}）" for device, ok, message in results if not ok]
    done = len(results) - len(failed)
    if done:
        setting.away_mode = True
        setting.save(update_fields=["away_mode"])
    return JsonResponse({
        "status": "error" if failed else "success",
        "away_mode": setting.away_mode,
        "message": f"{done}台をOFFにしました" + (f"　失敗: {'、'.join(failed)}" if failed else ""),
        "off_devices": [device.device_id for device, ok, _ in results if ok],
    })


# =========================================
# デバイス管理
# =========================================

@staff_only
@require_http_methods(["GET", "POST"])
def device_list(request):
    setting = SmartHomeSetting.load()
    devices = Device.objects.select_related("card").order_by("id")

    if request.method == "POST":
        climate_id = request.POST.get("climate_device")
        setting.climate_device = (
            devices.filter(pk=climate_id).first() if (climate_id or "").isdigit() else None
        )
        try:
            target = float(request.POST.get("month_target_kwh") or 0)
            if not 0 <= target < 100000:
                raise ValueError
        except ValueError:
            messages.error(request, "今月の目標は数字で入力してください。")
            return redirect("smarthome_devices")
        setting.month_target_kwh = target or None
        setting.save(update_fields=["climate_device", "month_target_kwh"])

        away_ids = [i for i in request.POST.getlist("away_off") if i.isdigit()]
        Device.objects.filter(pk__in=away_ids).update(away_off=True)
        Device.objects.exclude(pk__in=away_ids).update(away_off=False)
        messages.success(request, "保存しました。")
        return redirect("smarthome_devices")

    return render(request, "smarthome/devices.html", {
        "devices": [(d, services.has_status(d)) for d in devices],
        "climate_choices": [d for d in devices if d.device_type in ("hub", "meter") and services.has_status(d)],
        "setting": setting,
    })


@staff_only
@require_http_methods(["GET", "POST"])
def device_edit(request, pk=None):
    device = get_object_or_404(Device, pk=pk) if pk else Device()
    card = getattr(device, "card", None) if pk else None

    if request.method == "POST":
        form = DeviceForm(request.POST, instance=device)
        card_form = CardForm(request.POST, instance=card, prefix="card")
        commands = CommandFormSet(request.POST, instance=device, prefix="cmd")
        if all([form.is_valid(), card_form.is_valid(), commands.is_valid()]):
            with transaction.atomic():
                device = form.save()
                commands.instance = device
                commands.save()
                # 表示しない新規デバイスにはカードを作らない
                if card or card_form.cleaned_data["visible"]:
                    new_card = card_form.save(commit=False)
                    new_card.device = device
                    new_card.title = new_card.title or device.name
                    new_card.save()
            messages.success(request, f"「{device.name}」を保存しました。")
            return redirect("smarthome_devices")
    else:
        initial = {} if pk else {
            key: request.GET[key] for key in ("name", "device_type", "device_id") if key in request.GET
        }
        form = DeviceForm(instance=device, initial=initial)
        card_form = CardForm(
            instance=card, prefix="card", initial=None if card else {"visible": False}
        )
        commands = CommandFormSet(instance=device, prefix="cmd")

    return render(request, "smarthome/device_edit.html", {
        "device": device,
        "form": form,
        "card_form": card_form,
        "commands": commands,
        "command_labels": services.COMMAND_LABELS,
        "standard_commands": {k: list(v) for k, v in services.STANDARD_COMMANDS.items()},
    })


@staff_only
@require_POST
def device_delete(request, pk):
    device = get_object_or_404(Device, pk=pk)
    name = device.name
    device.delete()
    messages.success(request, f"「{name}」を削除しました。")
    return redirect("smarthome_devices")


# SwitchBotの種類名 → このアプリの種類
SWITCHBOT_TYPES = [
    ("hub", "hub"), ("meter", "meter"), ("plug", "concent"),
    ("light", "light_detail"), ("bulb", "light_detail"),
    ("air conditioner", "aircon"), ("tv", "tv"),
]


@staff_only
@require_GET
def switchbot_devices(request):
    """SwitchBotアカウントにあって、まだ登録していない機器の一覧"""
    try:
        data = SwitchBot.list_switchbot_devices()
        ok, message = services.result_message(data)
    except Exception as e:
        ok, message = False, f"通信エラー（{type(e).__name__}）"
    if not ok:
        return JsonResponse({"status": "error", "message": message}, status=502)

    registered = set(Device.objects.values_list("device_id", flat=True))
    body = data.get("body") or {}
    found = []
    for item, infrared in (
        [(i, False) for i in body.get("deviceList") or []]
        + [(i, True) for i in body.get("infraredRemoteList") or []]
    ):
        if item.get("deviceId") in registered:
            continue
        kind = item.get("remoteType" if infrared else "deviceType") or ""
        guess = next((t for word, t in SWITCHBOT_TYPES if word in kind.lower()), "remote")
        if infrared and guess == "light_detail":
            guess = "light"  # 赤外線ライトは状態が取れないのでON/OFF別ボタンのカード
        found.append({
            "device_id": item.get("deviceId"),
            "name": item.get("deviceName"),
            "kind": kind,
            "device_type": guess,
        })
    return JsonResponse({"status": "success", "devices": found})


# =========================================
# 操作履歴
# =========================================

@staff_only
@require_GET
def history(request):
    logs = OperationLog.objects.select_related("device")
    failed_only = request.GET.get("failed") == "1"
    if failed_only:
        logs = logs.filter(success=False)
    return render(request, "smarthome/history.html", {"logs": logs, "failed_only": failed_only})


# =========================================
# スクリーンセイバー設定ページ
# =========================================

@staff_only
@require_http_methods(["GET", "POST"])
def screensaver_settings(request):

    if request.method == "POST":

        action = request.POST.get("action")

        
        # -----------------------------
        # メディアアップロード
        # -----------------------------

        if action == "upload":

            is_ajax = (
                request.headers.get("X-Requested-With")
                == "XMLHttpRequest"
            )

            def upload_response(success, message, status=200):
                if is_ajax:
                    return JsonResponse({
                        "success": success,
                        "message": message,
                    }, status=status)

                if success:
                    messages.success(request, message)
                else:
                    messages.error(request, message)

                return redirect("screensaver_settings")

            uploaded_file = request.FILES.get("file")

            if not uploaded_file:
                return upload_response(
                    False,
                    "ファイルを選択してください。",
                    400
                )

            if uploaded_file.size > 500 * 1024 * 1024:
                return upload_response(
                    False,
                    "ファイルは500MB以下にしてください。",
                    400
                )

            ext = Path(uploaded_file.name).suffix.lower()

            image_ext = [
                ".jpg", ".jpeg", ".png", ".webp", ".gif"
            ]

            video_ext = [
                ".mp4", ".webm", ".mov"
            ]

            if ext in image_ext:
                media_type = "image"

            elif ext in video_ext:
                media_type = "video"

            else:
                return upload_response(
                    False,
                    "対応していないファイル形式です。",
                    400
                )

            title = Path(uploaded_file.name).stem

            try:

                ScreenSaverMedia.objects.create(
                    title=title,
                    media_type=media_type,
                    file=uploaded_file,
                    is_active=True,
                    order=(
                        ScreenSaverMedia.objects.count() + 1
                    ),
                    duration=10
                )

                return upload_response(
                    True,
                    f"{title} を追加しました。"
                )

            except Exception as error:

                print(
                    "ScreenSaver upload error:",
                    error
                )

                return upload_response(
                    False,
                    "ファイルの保存に失敗しました。",
                    500
                )


        # -----------------------------
        # 削除
        # -----------------------------

        elif action == "delete":

            media_id = request.POST.get("media_id")

            media = get_object_or_404(
                ScreenSaverMedia,
                pk=media_id
            )

            if media.file:
                media.file.delete(save=False)

            media.delete()

            messages.success(request, "削除しました。")

        # -----------------------------
        # 有効・無効
        # -----------------------------

        elif action == "toggle":

            media = get_object_or_404(
                ScreenSaverMedia,
                pk=request.POST.get("media_id")
            )

            media.is_active = not media.is_active
            media.save(update_fields=["is_active"])

            messages.success(request, "設定を変更しました。")

        # -----------------------------
        # 画像表示時間変更
        # -----------------------------

        elif action == "duration":

            media = get_object_or_404(
                ScreenSaverMedia,
                pk=request.POST.get("media_id")
            )

            if media.media_type == "image":
                try:
                    duration = int(request.POST.get("duration", 10))

                    if 1 <= duration <= 3600:
                        media.duration = duration
                        media.save(update_fields=["duration"])
                        messages.success(request, "表示時間を変更しました。")
                    else:
                        messages.error(request, "1〜3600秒で指定してください。")

                except (ValueError, TypeError):
                    messages.error(request, "秒数が正しくありません。")

        # -----------------------------
        # 開始までの時間
        # -----------------------------

        elif action == "idle":

            seconds = request.POST.get("idle_seconds", "")

            if seconds.isdecimal() and 5 <= int(seconds) <= 3600:
                SmartHomeSetting.load()
                SmartHomeSetting.objects.filter(pk=1).update(
                    screensaver_idle_seconds=int(seconds)
                )
                messages.success(request, "開始までの時間を変更しました。")
            else:
                messages.error(request, "5〜3600秒で指定してください。")

        return redirect("screensaver_settings")

    # -----------------------------
    # GET: 一覧表示
    # -----------------------------

    media_list = ScreenSaverMedia.objects.all()

    context = {
        "media_list": media_list,
        "setting": SmartHomeSetting.load(),
        "image_count": media_list.filter(media_type="image").count(),
        "video_count": media_list.filter(media_type="video").count(),
        "active_count": media_list.filter(is_active=True).count(),
    }

    return render(
        request,
        "smarthome/screensaver_settings.html",
        context
    )
