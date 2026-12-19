from django.db import models
from django.core.validators import FileExtensionValidator

class Device(models.Model):

    TYPE_CHOICES = [
        ("hub","ハブ"),
        ("light", "ライト"),
        ("light_detail","ライト詳細付き"),
        ("concent","コンセント"),
        ("tv", "テレビ"),
        ("aircon", "エアコン"),
        ("PC","パソコン"),
        ("remote", "リモコン"),
        ("meter", "温湿度計"),
    ]

    name = models.CharField(max_length=100)

    device_id = models.CharField(
        max_length=100,
        unique=True
    )

    device_type = models.CharField(
        max_length=20,
        choices=TYPE_CHOICES
    )
    # 複数機能のキー一覧を配列で保持
    FEATURE_CHOICES = [
        ("power_check","電源チェック"),
        ("brightness_step", "ライト：明るさ調整"),
        ("brightness_slider", "ライト：明るさ調整（詳細）"),
        ("temperate_step", "ライト：調色（冷暖）"),
        ("temperate_slider", "ライト：調色（冷暖）（詳細）"),
        ("color_slider", "ライト：色変更（詳細）"),
        ("scene", "ライト：シーン切り替え"),
        ("night_light", "ライト：常夜灯"),
        ("timer_30", "ライト：30分切タイマー"),
    ]
    # ↓↓↓ この行が必要です ↓↓↓
    features = models.JSONField(default=list, blank=True, verbose_name="対応機能")

    # 外出モードでまとめてOFFにする対象か
    away_off = models.BooleanField(default=False, verbose_name="外出モードでOFFにする")
    # 詳細ライトの「リセット」で戻す状態（未設定なら LIGHT_DEFAULT）
    light_default = models.JSONField(default=dict, blank=True, verbose_name="ライトのデフォルト状態")
    # 最後に送信した設定（エアコン）や電力の前回計測値。APIから状態を取れないものを保持する
    state = models.JSONField(default=dict, blank=True, editable=False, verbose_name="内部状態")

    LIGHT_DEFAULT = {"brightness": 80, "mode": "temp", "temp": 4000, "color": "#FFBE53"}
    AIRCON_DEFAULT = {"temp": 24, "mode": 2, "fan": 1, "power": "off"}

    def get_light_default(self):
        return {**self.LIGHT_DEFAULT, **(self.light_default or {})}

    def get_aircon_state(self):
        saved = self.state or {}
        return {k: saved.get(k, v) for k, v in self.AIRCON_DEFAULT.items()}

    def __str__(self):
        return self.name
    
class Command(models.Model):

    device = models.ForeignKey(
        Device,
        on_delete=models.CASCADE,
        related_name="commands"
    )

    name = models.CharField(
        max_length=100
    )
    TYPE_CHOICES = [
            ("command", "command"),
            ("customize", "customize"),
        ]
    command_type = models.CharField(
            max_length=20,
            choices=TYPE_CHOICES
        )

    command = models.CharField(
        max_length=100
    )
    parameter = models.CharField(
        max_length=500,
        default="default"
    )


    def __str__(self):
        return f"{self.device.name} - {self.name}"

class Card(models.Model):

    device = models.OneToOneField(
        Device,
        on_delete=models.CASCADE,
        related_name="card"
    )
    title = models.CharField(
        max_length=100
    )
    sub_title = models.CharField(
            max_length=100
        )

    x = models.IntegerField(default=0)
    y = models.IntegerField(default=0)

    width = models.IntegerField(default=4)
    height = models.IntegerField(default=4)

    visible = models.BooleanField(default=True)

    def __str__(self):
        return f"{self.device.name} Card"
    
class OperationLog(models.Model):
    # どのデバイスに対する操作か（デバイス削除時もログを残すため SET_NULL）
    device = models.ForeignKey(
        Device,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="logs",
        verbose_name="デバイス"
    )
    
    # 実行した操作内容（例: '電源ON', '温度変更: 25°C', 'シャットダウン'）
    action = models.CharField(max_length=200, verbose_name="操作内容")
    
    # 送信したコマンドや追加データ（任意・JSON形式）
    details = models.JSONField(default=dict, blank=True, verbose_name="詳細データ")
    
    success = models.BooleanField(default=True, verbose_name="成功")
    message = models.CharField(max_length=200, blank=True, default="", verbose_name="結果")

    # 実行日時（新しい順で並び替え）
    created_at = models.DateTimeField(auto_now_add=True, verbose_name="操作日時")

    class Meta:
        verbose_name = "操作履歴"
        verbose_name_plural = "操作履歴"
        ordering = ["-created_at"]

    def __str__(self):
        device_name = self.device.name if self.device else "不明なデバイス"
        return f"[{self.created_at.strftime('%Y-%m-%d %H:%M:%S')}] {device_name} - {self.action}"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        
        # 保存後に100件を超える古いログを削除
        MAX_LOG_COUNT = 100
        
        # 100件以降の古いレコードのIDリストを取得
        old_ids = OperationLog.objects.order_by("-created_at").values_list("id", flat=True)[MAX_LOG_COUNT:]
        
        if old_ids:
            OperationLog.objects.filter(id__in=list(old_ids)).delete()

class DailyPowerConsumption(models.Model):
    device = models.ForeignKey(Device, on_delete=models.CASCADE, related_name="power_records")
    date = models.DateField(verbose_name="記録日")
    power_kwh = models.FloatField(verbose_name="消費電力量(kWh)")
    # 0時〜23時の内訳(kWh)。空の行は旧方式（使用分数をWhとして記録）なので集計に使わない
    hourly = models.JSONField(default=list, blank=True, verbose_name="時間別(kWh)")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ("device", "date")


class SmartHomeSetting(models.Model):
    """スマートホーム全体の設定（常に1行だけ）"""

    climate_device = models.ForeignKey(
        Device,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
        verbose_name="室温・湿度の取得元",
    )
    screensaver_idle_seconds = models.PositiveIntegerField(
        default=10, verbose_name="スクリーンセーバーまでの秒数"
    )
    month_target_kwh = models.FloatField(null=True, blank=True, verbose_name="今月の目標(kWh)")
    away_mode = models.BooleanField(default=False, verbose_name="外出モード")

    @classmethod
    def load(cls):
        return cls.objects.get_or_create(pk=1)[0]

    def __str__(self):
        return "スマートホーム設定"


def screensaver_upload_path(instance, filename):
    folder = (
        "videos"
        if instance.media_type == "video"
        else "images"
    )
    return f"smarthome/screensaver/{folder}/{filename}"

class ScreenSaverMedia(models.Model):
    MEDIA_TYPES = [("image", "画像"),("video", "動画"),]
    title = models.CharField( max_length=100)
    media_type = models.CharField(max_length=10,choices=MEDIA_TYPES)
    file = models.FileField(
        upload_to=screensaver_upload_path,
        validators=[
            FileExtensionValidator(
                allowed_extensions=[
                    "jpg", "jpeg", "png", "webp", "gif",
                    "mp4", "webm", "mov"
                ]
            )
        ]
    )
    is_active = models.BooleanField(default=True)
    order = models.PositiveIntegerField(default=0)
    duration = models.PositiveIntegerField(default=10,help_text="画像の表示秒数。動画の場合は使用しない")
    created_at = models.DateTimeField(auto_now_add=True)
    class Meta:
        ordering = ["order", "id"]
        verbose_name = "スクリーンセイバーメディア"
        verbose_name_plural = "スクリーンセイバーメディア"

    def __str__(self):
        return self.title