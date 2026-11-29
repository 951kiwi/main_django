from django.db import models


MODE_CHOICES = [
    ("default", "通常"),
    ("pinball", "ピンボール"),
    ("half", "ハーフ＆ハーフ"),
    ("peek", "はみ出しカード"),
    ("third", "3分の1ゲーム"),
]


class BingoNumber(models.Model):
    number = models.PositiveSmallIntegerField(unique=True, verbose_name="番号")
    enabled = models.BooleanField(default=True, verbose_name="抽選対象")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["number"]
        verbose_name = "ビンゴ番号"
        verbose_name_plural = "ビンゴ番号"

    def __str__(self):
        return str(self.number)


class BingoGame(models.Model):
    active_mode = models.CharField(max_length=12, choices=MODE_CHOICES, default="default", verbose_name="現在のモード")
    next_mode = models.CharField(max_length=12, choices=MODE_CHOICES, default="default", verbose_name="次のモード")
    pinball_range = models.CharField(max_length=8, default="1-15", verbose_name="ピンボール範囲")
    half_range = models.CharField(max_length=8, default="1-35", verbose_name="ハーフ範囲")
    reloads_remaining = models.PositiveSmallIntegerField(default=0, verbose_name="残りリロード")
    round_number = models.PositiveIntegerField(default=0, verbose_name="ラウンド")
    is_started = models.BooleanField(default=False, verbose_name="ゲーム開始")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "ビンゴゲーム設定"
        verbose_name_plural = "ビンゴゲーム設定"

    def __str__(self):
        return f"BINGO GAME #{self.pk}"


class BingoCard(models.Model):
    game = models.ForeignKey(BingoGame, on_delete=models.CASCADE, related_name="cards")
    slot = models.PositiveSmallIntegerField()
    number = models.PositiveSmallIntegerField()
    candidates = models.JSONField(default=list, blank=True)
    is_revealed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["slot"]
        constraints = [
            models.UniqueConstraint(fields=["game", "slot"], name="bingo_unique_game_slot"),
            models.UniqueConstraint(fields=["game", "number"], name="bingo_unique_game_card_number"),
        ]
        verbose_name = "トランプ"
        verbose_name_plural = "トランプ"

    def __str__(self):
        return f"Game {self.game_id} / Card {self.slot}"


class BingoDraw(models.Model):
    game = models.ForeignKey(BingoGame, on_delete=models.CASCADE, related_name="draws")
    number = models.ForeignKey(BingoNumber, on_delete=models.PROTECT, related_name="draws")
    card_slot = models.PositiveSmallIntegerField()
    mode = models.CharField(max_length=12, choices=MODE_CHOICES)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "pk"]
        constraints = [
            models.UniqueConstraint(fields=["game", "number"], name="bingo_unique_drawn_number"),
            models.UniqueConstraint(fields=["game", "card_slot", "created_at"], name="bingo_unique_draw_event"),
        ]
        verbose_name = "抽選履歴"
        verbose_name_plural = "抽選履歴"

    def __str__(self):
        return f"{self.number.number} ({self.created_at:%Y-%m-%d %H:%M})"
