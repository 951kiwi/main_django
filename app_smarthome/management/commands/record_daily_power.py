from django.core.management.base import BaseCommand

from app_smarthome.models import Device
from app_smarthome.services import fetch_statuses, power_summary


class Command(BaseCommand):
    help = (
        "プラグの消費電力を計測して積算する。"
        "ホーム画面を開いていない間も記録したい場合は、5分おきに実行する"
    )

    def handle(self, *args, **options):
        statuses = fetch_statuses(Device.objects.filter(device_type="concent"))
        for device_id, status in statuses.items():
            if status.get("statusCode") != 100:
                self.stderr.write(f"[{device_id}] 取得失敗: {status.get('message')}")
        self.stdout.write(f"今日の合計: {power_summary()['today']} kWh")
