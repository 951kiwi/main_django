from datetime import datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.urls import reverse

from . import services
from .models import Card, Command, DailyPowerConsumption, Device, OperationLog, SmartHomeSetting

SEND = "app_smarthome.SwitchBot.send_switchbot_command"
FETCH = "app_smarthome.SwitchBot.fetch_switchbot_status"
OK = {"statusCode": 100, "message": "success", "body": {}}
TOKYO = ZoneInfo("Asia/Tokyo")


class SmartHomeTestCase(TestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_user("staff", is_staff=True)
        self.client.force_login(self.user)
        self.light = Device.objects.create(name="キッチン", device_id="AAA111", device_type="light_detail")
        self.aircon = Device.objects.create(name="エアコン", device_id="02-1", device_type="aircon")
        self.plug = Device.objects.create(name="プラグ", device_id="BBB222", device_type="concent")
        self.hub = Device.objects.create(name="ハブ", device_id="CCC333", device_type="hub")
        for i, d in enumerate([self.light, self.aircon, self.plug]):
            Card.objects.create(device=d, title=d.name, sub_title="", x=i * 4, y=0, width=4, height=5)

    def operate(self, device, name, parameter=None):
        data = {"device_id": device.device_id, "command_name": name}
        if parameter is not None:
            data["parameter"] = parameter
        return self.client.post(reverse("home"), data).json()


class AccessTests(SmartHomeTestCase):
    def test_anonymous_is_sent_to_login(self):
        self.client.logout()
        for name in ("home", "smarthome_devices", "smarthome_history", "screensaver_settings"):
            self.assertIn("/login/", self.client.get(reverse(name)).url)
        with patch(SEND) as send:
            response = self.client.post(reverse("home"), {"device_id": "AAA111", "command_name": "ON"})
            away = self.client.post(reverse("smarthome_away"), {"on": "1"})
        self.assertEqual((response.status_code, away.status_code), (401, 401))
        send.assert_not_called()

    def test_self_registered_user_is_rejected(self):
        self.client.force_login(get_user_model().objects.create_user("anyone"))
        self.assertEqual(self.client.get(reverse("home")).status_code, 403)
        with patch(SEND) as send:
            self.assertEqual(self.client.post(reverse("home"), {}).status_code, 403)
        send.assert_not_called()

    def test_pages_render(self):
        for url in (
            reverse("home"), reverse("smarthome_devices"), reverse("smarthome_history"),
            reverse("screensaver_settings"), reverse("smarthome_device_add"),
            reverse("smarthome_device_edit", args=[self.light.pk]),
        ):
            self.assertEqual(self.client.get(url).status_code, 200, url)


class OperateTests(SmartHomeTestCase):
    def test_color_is_converted_and_logged(self):
        with patch(SEND, return_value=OK) as send:
            self.assertEqual(self.operate(self.light, "color-set", "#FF8000")["status"], "success")
        send.assert_called_once_with("AAA111", "setColor", "255:128:0", "command")
        self.assertTrue(OperationLog.objects.get().success)

    def test_registered_command_wins_over_standard(self):
        Command.objects.create(device=self.light, name="ON", command_type="customize", command="mine")
        with patch(SEND, return_value=OK) as send:
            self.operate(self.light, "ON")
        send.assert_called_once_with("AAA111", "mine", "default", "customize")

    def test_switchbot_error_is_reported(self):
        with patch(SEND, return_value={"statusCode": 161}):
            data = self.operate(self.light, "ON")
        self.assertEqual((data["status"], data["message"]), ("error", "デバイスがオフラインです"))
        log = OperationLog.objects.get()
        self.assertEqual((log.success, log.message), (False, "デバイスがオフラインです"))

    def test_unregistered_and_network_error(self):
        with patch(SEND) as send:
            self.assertIn("未登録", self.operate(self.light, "nothing")["message"])
            send.assert_not_called()
        with patch(SEND, side_effect=TimeoutError):
            self.assertIn("通信エラー", self.operate(self.light, "ON")["message"])
        self.assertEqual(OperationLog.objects.filter(success=False).count(), 2)

    def test_aircon_keeps_settings(self):
        with patch(SEND, return_value=OK) as send:
            # OFF中の変更は保存だけ
            self.operate(self.aircon, "AirC_set_all", "27,5,3,off")
            send.assert_not_called()
            self.operate(self.aircon, "AirC_set_all", "27,5,3,on")
            send.assert_called_once_with("02-1", "setAll", "27,5,3,on", "command")
        self.aircon.refresh_from_db()
        self.assertEqual(self.aircon.get_aircon_state(), {"temp": 27, "mode": 5, "fan": 3, "power": "on"})

    def test_aircon_failure_does_not_change_state(self):
        with patch(SEND, return_value={"statusCode": 171}):
            data = self.operate(self.aircon, "AirC_set_all", "27,5,3,on")
        self.assertEqual(data["aircon_state"]["power"], "off")

    def test_aircon_rejects_bad_value(self):
        with patch(SEND) as send:
            self.assertEqual(self.operate(self.aircon, "AirC_set_all", "99,2,1,on")["status"], "error")
        send.assert_not_called()

    def test_light_reset_sends_default(self):
        self.light.light_default = {"brightness": 50, "mode": "color", "color": "#0000FF"}
        self.light.save()
        with patch(SEND, return_value=OK) as send:
            self.operate(self.light, "light-reset")
        self.assertEqual(
            [c.args[1:3] for c in send.call_args_list],
            [("setBrightness", "50"), ("setColor", "0:0:255")],
        )


class AwayTests(SmartHomeTestCase):
    def test_turns_off_only_targets_and_clears_on_operation(self):
        Device.objects.filter(pk__in=[self.light.pk, self.aircon.pk]).update(away_off=True)
        with patch(SEND, return_value=OK) as send:
            data = self.client.post(reverse("smarthome_away"), {"on": "1"}).json()
            self.assertTrue(data["away_mode"])
            self.assertEqual(
                sorted(c.args[:3] for c in send.call_args_list),
                [("02-1", "setAll", "24,2,1,off"), ("AAA111", "turnOff", "default")],
            )
            self.assertFalse(self.operate(self.light, "ON")["away_mode"])
        self.assertEqual(OperationLog.objects.filter(action="外出モード: OFF").count(), 2)

    def test_partial_failure_and_no_target(self):
        self.assertIn("対象がありません", self.client.post(reverse("smarthome_away"), {"on": "1"}).json()["message"])
        Device.objects.filter(pk__in=[self.light.pk, self.plug.pk]).update(away_off=True)

        def fail_plug(device_id, *args):
            return {"statusCode": 161} if device_id == "BBB222" else OK

        with patch(SEND, side_effect=fail_plug):
            data = self.client.post(reverse("smarthome_away"), {"on": "1"}).json()
        self.assertEqual((data["status"], data["off_devices"]), ("error", ["AAA111"]))
        self.assertIn("プラグ", data["message"])


class StatusTests(SmartHomeTestCase):
    def test_one_failure_does_not_stop_others_and_climate(self):
        setting = SmartHomeSetting.load()
        setting.climate_device = self.hub
        setting.save()

        def fetch(device_id):
            if device_id == "AAA111":
                raise TimeoutError
            body = {"temperature": 22.5, "humidity": 48} if device_id == "CCC333" else {"power": "on", "weight": 10}
            return {"statusCode": 100, "body": body}

        with patch(FETCH, side_effect=fetch) as mock:
            data = self.client.get(reverse("all_devices_status")).json()
        self.assertEqual(data["climate"], {"temperature": 22.5, "humidity": 48})
        self.assertEqual(data["devices"]["AAA111"]["statusCode"], 500)
        self.assertEqual(data["devices"]["BBB222"]["body"]["weight"], 10)
        # 赤外線リモコンは問い合わせない
        self.assertNotIn("02-1", [c.args[0] for c in mock.call_args_list])

    def test_power_is_integrated_from_watts(self):
        start = datetime(2026, 12, 19, 10, 0, tzinfo=TOKYO)
        for minutes, watts in [(0, 600), (10, 600), (20, 1200), (80, 1200)]:
            services.record_power(self.plug, {"weight": watts}, start + timedelta(minutes=minutes))
        record = DailyPowerConsumption.objects.get()
        # 600W×10分 + 平均900W×10分 = 0.25kWh。60分の空白は数えない
        self.assertAlmostEqual(record.power_kwh, 0.25)
        self.assertAlmostEqual(record.hourly[10], 0.25)


class DeviceManagerTests(SmartHomeTestCase):
    def form(self, **extra):
        return {
            "name": "新ライト", "device_type": "light_detail", "device_id": "DDD444",
            "light_brightness": "30", "light_mode": "temp", "light_temp": "3000", "light_color": "#ffffff",
            "card-visible": "on", "card-title": "", "card-sub_title": "",
            "card-x": "0", "card-y": "5", "card-width": "4", "card-height": "5",
            "cmd-TOTAL_FORMS": "1", "cmd-INITIAL_FORMS": "0",
            "cmd-0-name": "ON", "cmd-0-command_type": "command",
            "cmd-0-command": "turnOn", "cmd-0-parameter": "default",
            **extra,
        }

    def test_add_edit_delete(self):
        response = self.client.post(reverse("smarthome_device_add"), self.form())
        self.assertRedirects(response, reverse("smarthome_devices"), fetch_redirect_response=False)
        device = Device.objects.get(device_id="DDD444")
        self.assertEqual(device.get_light_default()["brightness"], 30)
        self.assertEqual((device.card.title, device.commands.count()), ("新ライト", 1))
        self.client.post(reverse("smarthome_device_delete", args=[device.pk]))
        self.assertFalse(Device.objects.filter(device_id="DDD444").exists())

    def test_overlap_and_overflow_are_rejected(self):
        for extra, text in [({"card-y": "0"}, "重なっています"), ({"card-x": "14"}, "はみ出します")]:
            response = self.client.post(reverse("smarthome_device_add"), self.form(**extra))
            self.assertContains(response, text)
        self.assertFalse(Device.objects.filter(device_id="DDD444").exists())

    def test_list_settings(self):
        self.client.post(reverse("smarthome_devices"), {
            "away_off": [self.light.pk], "climate_device": self.hub.pk, "month_target_kwh": "120",
        })
        setting = SmartHomeSetting.load()
        self.assertEqual((setting.climate_device, setting.month_target_kwh), (self.hub, 120))
        self.assertEqual(list(Device.objects.filter(away_off=True)), [self.light])
