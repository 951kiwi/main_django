from django.db import migrations, models


def copy_first_place_points(apps, schema_editor):
    """これまでの「1位の点」を、正解した人全員に入る点として引き継ぐ"""
    Question = apps.get_model("app_Xmas", "Question")
    for q in Question.objects.all():
        q.points = q.points_1st
        q.save(update_fields=["points"])


class Migration(migrations.Migration):

    dependencies = [
        ('app_Xmas', '0012_question_explanation'),
    ]

    operations = [
        migrations.AddField(
            model_name='question',
            name='points',
            field=models.PositiveIntegerField(default=10, verbose_name='正解の点'),
        ),
        migrations.RunPython(copy_first_place_points, migrations.RunPython.noop),
        migrations.RemoveField(model_name='question', name='points_1st'),
        migrations.RemoveField(model_name='question', name='points_2nd'),
        migrations.RemoveField(model_name='question', name='points_3rd'),
        migrations.RemoveField(model_name='question', name='points_other'),
        migrations.AddField(
            model_name='quizstate',
            name='asked_ids',
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name='quizstate',
            name='show_final',
            field=models.BooleanField(default=False),
        ),
        migrations.AddField(
            model_name='quizstate',
            name='total_questions',
            field=models.PositiveIntegerField(default=10),
        ),
    ]
