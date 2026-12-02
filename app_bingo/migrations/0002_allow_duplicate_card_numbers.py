from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("app_bingo", "0001_initial"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="bingocard",
            name="bingo_unique_game_card_number",
        ),
    ]
