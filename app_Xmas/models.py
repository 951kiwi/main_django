import os
import uuid
from datetime import timedelta

from django.core.exceptions import ValidationError
from django.core.validators import FileExtensionValidator, MinValueValidator, RegexValidator
from django.db import models, transaction
from django.db.models import F, Sum
from django.db.models.functions import Coalesce

# この名前のPlayerは管理用。TV・得点・順位には出さない
ADMIN_PLAYER_NAME = "admin"

# 動画問題で「出題」を押してから動画が始まるまでの秒数（TVの読み込み時間を兼ねる）
VIDEO_LEAD_SECONDS = 3

VIDEO_EXTENSIONS = ["mp4", "webm", "m4v", "mov"]


def question_video_path(instance, filename):
    # ファイル名から答えがわからないようにランダムな名前で保存する
    return f"xmas/questions/{uuid.uuid4().hex}{os.path.splitext(filename)[1].lower()}"


def choice_image_path(instance, filename):
    return f"xmas/choices/{uuid.uuid4().hex}{os.path.splitext(filename)[1].lower()}"


class PlayerQuerySet(models.QuerySet):
    def participants(self):
        return self.exclude(name=ADMIN_PLAYER_NAME)

    def with_score(self):
        """合計得点 = クイズで得た点 + 手動調整"""
        return self.annotate(
            score=F("adjustment") + Coalesce(Sum("answer__points"), 0)
        ).order_by("-score", "id")


# Create your models here.
class Player(models.Model):
    name = models.CharField(max_length=50)
    photo = models.ImageField(
        upload_to="xmas/players/",
        blank=True,
        null=True
    )
    joined_at = models.DateTimeField(auto_now_add=True)
    adjustment = models.IntegerField("手動調整", default=0)

    objects = PlayerQuerySet.as_manager()

    def save(self, *args, **kwargs):
    # 既存データがある場合
        if self.pk:
            try:
                old = Player.objects.get(pk=self.pk)
                if old.photo and old.photo != self.photo:
                    if os.path.isfile(old.photo.path):
                        os.remove(old.photo.path)
            except Player.DoesNotExist:
                pass

        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        if self.photo and os.path.isfile(self.photo.path):
            os.remove(self.photo.path)
        super().delete(*args, **kwargs)

    def __str__(self):
        return self.name

class Data(models.Model):
    surprise = models.BooleanField()

class Question(models.Model):
    ANSWER_TYPES = [("choice", "4択"), ("text", "入力（設定画面で○を付ける）")]

    text = models.TextField()
    answer_type = models.CharField("答え方", max_length=10, choices=ANSWER_TYPES, default="choice")
    choice_a = models.CharField(max_length=100, blank=True)
    choice_b = models.CharField(max_length=100, blank=True)
    choice_c = models.CharField(max_length=100, blank=True)
    choice_d = models.CharField(max_length=100, blank=True)
    correct = models.CharField(
        max_length=1, blank=True,
        choices=[('A','A'),('B','B'),('C','C'),('D','D')]
    )
    answer_text = models.CharField(
        "正解（入力問題）", max_length=100, blank=True,
        help_text="正解発表でTVとスマホに出ます。○を付けるのは設定画面で",
    )

    time_limit = models.PositiveIntegerField(
        "回答時間（秒）", default=10, validators=[MinValueValidator(1)]
    )

    explanation = models.TextField("解説", blank=True, help_text="正解発表のときにTVとスマホに出ます")

    # 正解した人に入る点（早い順の点が空なら、速さに関係なく全員この点）
    points = models.PositiveIntegerField("正解の点", default=10)
    speed_points = models.CharField(
        "早い順の点", max_length=100, blank=True,
        validators=[RegexValidator(r"^\s*\d+(\s*,\s*\d+)*\s*$", "「10,7,6,5」のように数字をカンマで区切ってください")],
        help_text="例: 10,7,6,5（1番目に正解した人が10点…。5番目以降は最後の点）。空なら正解者全員が「正解の点」",
    )

    # 動画問題（videoがあれば 動画 → 回答 → 答えの動画 → 正解発表 の流れになる）
    video = models.FileField(
        "問題の動画", upload_to=question_video_path, blank=True,
        validators=[FileExtensionValidator(VIDEO_EXTENSIONS)],
    )
    video_seconds = models.PositiveIntegerField(
        "動画を見せる秒数", null=True, blank=True, validators=[MinValueValidator(1)],
        help_text="この秒数で止めて回答に移ります",
    )
    video_while_answering = models.BooleanField(
        "動画を流しっぱなしにする", default=False,
        help_text="止めずに最後まで流し、流れている間に回答を受け付けます（曲当てなど）",
    )
    answer_video = models.FileField(
        "答えの動画", upload_to=question_video_path, blank=True,
        validators=[FileExtensionValidator(VIDEO_EXTENSIONS)],
        help_text="空なら、問題の動画の続きを流します",
    )

    # 選択肢の画像（どのボールか分かるように）
    choice_a_image = models.ImageField("Aの画像", upload_to=choice_image_path, blank=True)
    choice_b_image = models.ImageField("Bの画像", upload_to=choice_image_path, blank=True)
    choice_c_image = models.ImageField("Cの画像", upload_to=choice_image_path, blank=True)
    choice_d_image = models.ImageField("Dの画像", upload_to=choice_image_path, blank=True)

    FILE_FIELDS = (
        "video", "answer_video",
        "choice_a_image", "choice_b_image", "choice_c_image", "choice_d_image",
    )

    def choice_images(self):
        return {
            key: (image.url if image else None)
            for key, image in (
                ("A", self.choice_a_image), ("B", self.choice_b_image),
                ("C", self.choice_c_image), ("D", self.choice_d_image),
            )
        }

    @property
    def speed_point_list(self):
        return [int(v) for v in self.speed_points.split(",") if v.strip()] if self.speed_points.strip() else []

    @property
    def points_label(self):
        speed = self.speed_point_list
        return f"早い順に {'・'.join(map(str, speed))}点" if speed else f"正解で {self.points}点"

    def points_for(self, order):
        """order番目に正解した人の点"""
        speed = self.speed_point_list
        if not speed:
            return self.points
        return speed[min(order, len(speed)) - 1]

    @property
    def is_text(self):
        return self.answer_type == "text"

    def clean(self):
        if self.is_text:
            if not self.answer_text.strip():
                raise ValidationError({"answer_text": "正解を入力してください"})
        else:
            missing = {
                name: "入力してください"
                for name in ("choice_a", "choice_b", "choice_c", "choice_d", "correct")
                if not getattr(self, name)
            }
            if missing:
                raise ValidationError(missing)
        if self.video_while_answering and not self.video:
            raise ValidationError({"video": "流しっぱなしにする動画を選んでください"})
        if self.video and not self.video_while_answering and not self.video_seconds:
            raise ValidationError({"video_seconds": "動画を見せる秒数を入力してください"})

    def save(self, *args, **kwargs):
        old = Question.objects.filter(pk=self.pk).first() if self.pk else None
        super().save(*args, **kwargs)
        if old:
            for name in self.FILE_FIELDS:
                old_file = getattr(old, name)
                if old_file and old_file.name != getattr(self, name).name:
                    old_file.storage.delete(old_file.name)

    def delete(self, *args, **kwargs):
        files = [getattr(self, name) for name in self.FILE_FIELDS if getattr(self, name)]
        result = super().delete(*args, **kwargs)
        for f in files:
            f.storage.delete(f.name)
        return result

    def __str__(self):
        return self.text[:20]


class Answer(models.Model):
    player = models.ForeignKey(Player, on_delete=models.CASCADE)
    question = models.ForeignKey(Question, on_delete=models.CASCADE)
    choice = models.CharField(max_length=1, blank=True)
    text = models.CharField(max_length=100, blank=True)  # 入力問題の答え
    marked = models.BooleanField(default=False)  # 入力問題で設定画面から○を付けたか
    answered_at = models.DateTimeField(auto_now_add=True)
    points = models.PositiveIntegerField(default=0)  # 正解発表のときに確定する

    @property
    def is_correct(self):
        return self.marked if self.question.is_text else self.choice == self.question.correct

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["player", "question"], name="xmas_one_answer_per_question"
            )
        ]

# app_Xmas/models.py

class QuizState(models.Model):
    current_question = models.ForeignKey(
        Question,
        on_delete=models.SET_NULL,
        null=True,
        blank=True
    )
    is_accepting = models.BooleanField(default=False)  # 回答受付中か
    started_at = models.DateTimeField(null=True, blank=True)  # 回答開始時刻（動画問題では動画が終わる時刻）
    show_answer = models.BooleanField(default=False)  # ← 正解表示中か
    show_answer_video = models.BooleanField(default=False)  # 答えの動画を再生中か
    show_final = models.BooleanField(default=False)  # 最終発表を表示中か
    total_questions = models.PositiveIntegerField(default=10)  # 全部で何問出すか
    asked_ids = models.JSONField(default=list, blank=True)  # 出した問題のID（出した順）

    @property
    def asked_count(self):
        return len(self.asked_ids)

    @property
    def question_number(self):
        """今の問題が第何問か"""
        q = self.current_question
        return self.asked_ids.index(q.id) + 1 if q and q.id in self.asked_ids else None

    @property
    def video_starts_at(self):
        q = self.current_question
        if not (q and q.video and self.started_at):
            return None
        if q.video_while_answering:
            return self.started_at  # 動画と同時に回答が始まる
        return self.started_at - timedelta(seconds=q.video_seconds or 0)

    @property
    def ends_at(self):
        if not (self.current_question and self.started_at):
            return None
        return self.started_at + timedelta(seconds=self.current_question.time_limit)

    def phase(self, now):
        """waiting → (ready → video) → answering → closed → (answer_video) → result → … → final"""
        if self.show_final:
            return "final"
        if not self.current_question:
            return "waiting"
        if self.show_answer:
            return "result"
        if self.show_answer_video:
            return "answer_video"
        if not self.is_accepting or not self.started_at or now >= self.ends_at:
            return "closed"
        if now >= self.started_at:
            return "answering"
        if self.video_starts_at and now < self.video_starts_at:
            return "ready"
        return "video"

    @transaction.atomic
    def start(self, question, now):
        # 出し直した問題だけ回答を消す（ほかの問題で得た点は残す）
        Answer.objects.filter(question=question).delete()
        self.current_question = question
        if question.id not in self.asked_ids:
            self.asked_ids = [*self.asked_ids, question.id]
        self.show_final = False
        self.started_at = now
        if question.video:
            watch = 0 if question.video_while_answering else (question.video_seconds or 0)
            self.started_at += timedelta(seconds=VIDEO_LEAD_SECONDS + watch)
        self.is_accepting = True
        self.show_answer = False
        self.show_answer_video = False
        self.save()

    @transaction.atomic
    def reveal(self):
        """正解を発表し、正解者に点を付ける（早い順の点があれば回答の早い順）"""
        self.is_accepting = False
        self.show_answer = True
        self.show_answer_video = False
        self.save()
        self.score()

    def score(self):
        """今の問題の点を付け直す（入力問題で発表後に○を変えたときも呼ぶ）"""
        q = self.current_question
        answers = Answer.objects.filter(question=q).exclude(player__name=ADMIN_PLAYER_NAME)
        is_correct = {"marked": True} if q.is_text else {"choice": q.correct}
        answers.exclude(**is_correct).update(points=0)
        correct = answers.filter(**is_correct).order_by("answered_at", "id")
        if not q.speed_point_list:
            correct.update(points=q.points)
            return
        for order, answer in enumerate(correct, 1):
            answer.points = q.points_for(order)
            answer.save(update_fields=["points"])

    def wait(self):
        self.show_final = False
        self.current_question = None
        self.started_at = None
        self.is_accepting = False
        self.show_answer = False
        self.show_answer_video = False
        self.save()

    def final(self):
        """最終発表（得点表を順位で発表する）"""
        self.wait()
        self.show_final = True
        self.save()

    @transaction.atomic
    def reset(self):
        """得点・回答・出題数をすべて0に戻す"""
        Answer.objects.all().delete()
        Player.objects.update(adjustment=0)
        self.asked_ids = []
        self.wait()

# Create your models here.
class Link(models.Model):
    title = models.CharField(max_length=100)
    url = models.URLField()
    image = models.ImageField(upload_to='xmas/links/', blank=True, null=True ,default='links/dafault.jpg')
    rank = models.IntegerField(default=0)

    def __str__(self):
        return self.title
