# Generated for app_bingo
from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    initial = True
    dependencies = []
    operations = [
        migrations.CreateModel(
            name="BingoGame",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("active_mode", models.CharField(choices=[("default", "通常"), ("pinball", "ピンボール"), ("half", "ハーフ＆ハーフ"), ("peek", "はみ出しカード"), ("third", "3分の1ゲーム")], default="default", max_length=12, verbose_name="現在のモード")),
                ("next_mode", models.CharField(choices=[("default", "通常"), ("pinball", "ピンボール"), ("half", "ハーフ＆ハーフ"), ("peek", "はみ出しカード"), ("third", "3分の1ゲーム")], default="default", max_length=12, verbose_name="次のモード")),
                ("pinball_range", models.CharField(default="1-15", max_length=8, verbose_name="ピンボール範囲")),
                ("half_range", models.CharField(default="1-35", max_length=8, verbose_name="ハーフ範囲")),
                ("reloads_remaining", models.PositiveSmallIntegerField(default=0, verbose_name="残りリロード")),
                ("round_number", models.PositiveIntegerField(default=1, verbose_name="ラウンド")),
                ("is_started", models.BooleanField(default=False, verbose_name="ゲーム開始")),
                ("updated_at", models.DateTimeField(auto_now=True)),
            ],
            options={"verbose_name": "ビンゴゲーム設定", "verbose_name_plural": "ビンゴゲーム設定"},
        ),
        migrations.CreateModel(
            name="BingoNumber",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("number", models.PositiveSmallIntegerField(unique=True, verbose_name="番号")),
                ("enabled", models.BooleanField(default=True, verbose_name="抽選対象")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={"ordering": ["number"], "verbose_name": "ビンゴ番号", "verbose_name_plural": "ビンゴ番号"},
        ),
        migrations.CreateModel(
            name="BingoCard",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("slot", models.PositiveSmallIntegerField()),
                ("number", models.PositiveSmallIntegerField()),
                ("candidates", models.JSONField(blank=True, default=list)),
                ("is_revealed", models.BooleanField(default=False)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("game", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="cards", to="app_bingo.bingogame")),
            ],
            options={"ordering": ["slot"], "verbose_name": "トランプ", "verbose_name_plural": "トランプ"},
        ),
        migrations.CreateModel(
            name="BingoDraw",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("card_slot", models.PositiveSmallIntegerField()),
                ("mode", models.CharField(choices=[("default", "通常"), ("pinball", "ピンボール"), ("half", "ハーフ＆ハーフ"), ("peek", "はみ出しカード"), ("third", "3分の1ゲーム")], max_length=12)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("game", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="draws", to="app_bingo.bingogame")),
                ("number", models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name="draws", to="app_bingo.bingonumber")),
            ],
            options={"ordering": ["created_at", "pk"], "verbose_name": "抽選履歴", "verbose_name_plural": "抽選履歴"},
        ),
        migrations.AddConstraint(model_name="bingocard", constraint=models.UniqueConstraint(fields=("game", "slot"), name="bingo_unique_game_slot")),
        migrations.AddConstraint(model_name="bingocard", constraint=models.UniqueConstraint(fields=("game", "number"), name="bingo_unique_game_card_number")),
        migrations.AddConstraint(model_name="bingodraw", constraint=models.UniqueConstraint(fields=("game", "number"), name="bingo_unique_drawn_number")),
        migrations.AddConstraint(model_name="bingodraw", constraint=models.UniqueConstraint(fields=("game", "card_slot", "created_at"), name="bingo_unique_draw_event")),
    ]
