from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("app_bingo", "0002_allow_duplicate_card_numbers")]
    operations = [
        migrations.CreateModel(
            name="BingoParticipant",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("name", models.CharField(max_length=80, verbose_name="参加者名")),
                ("created_at", models.DateTimeField(auto_now_add=True)),
            ],
            options={"ordering": ["created_at", "pk"], "verbose_name": "参加者", "verbose_name_plural": "参加者"},
        ),
        migrations.CreateModel(
            name="BingoParticipantCard",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("card_number", models.PositiveIntegerField(verbose_name="カード番号")),
                ("numbers", models.JSONField(default=list, verbose_name="カード数字")),
                ("show_on_tv", models.BooleanField(default=False, verbose_name="テレビに表示")),
                ("participant", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="cards", to="app_bingo.bingoparticipant", verbose_name="参加者")),
            ],
            options={"ordering": ["card_number"], "verbose_name": "参加者カード", "verbose_name_plural": "参加者カード"},
        ),
        migrations.AddConstraint(
            model_name="bingoparticipantcard",
            constraint=models.UniqueConstraint(fields=("participant", "card_number"), name="bingo_unique_person_card"),
        ),
    ]
