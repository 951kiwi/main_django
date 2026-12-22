from django.core.exceptions import ValidationError
import shutil
import tempfile
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone

from .models import Answer, Player, Question, QuizState

MEDIA = tempfile.mkdtemp()


@override_settings(MEDIA_ROOT=MEDIA)
class XmasQuizTests(TestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        self.admin_player = Player.objects.create(name="admin")
        self.players = [Player.objects.create(name=f"P{i}") for i in range(1, 6)]
        self.q = self.make_question()
        self.state = QuizState.objects.create(id=1)
        self.state_url = reverse("Xmas:pc_state_api")
        self.admin_url = reverse("Xmas:admin")

    def make_question(self, **kwargs):
        return Question.objects.create(**{
            "text": "Q", "choice_a": "a", "choice_b": "b", "choice_c": "c", "choice_d": "d",
            "correct": "B", "points": 10, **kwargs,
        })

    def login_staff(self):
        user = get_user_model()(username="staff", is_staff=True, is_superuser=True)
        user.set_unusable_password()
        user.save()
        self.client.force_login(user)

    def join(self, name):
        return self.client.post(reverse("Xmas:join"), {"name": name})

    def answer(self, choice):
        return self.client.post(reverse("Xmas:quiz"), {"choice": choice})

    def scores(self):
        return {p["name"]: p["score"] for p in self.client.get(self.state_url).json()["players"]}

    # ----- join -----
    def test_join_known_name(self):
        self.assertRedirects(self.join(" P1　"), reverse("Xmas:quiz"))

    def test_join_failure_shows_error(self):
        self.assertContains(self.join("だれか"), "「だれか」は登録されていません")
        self.assertContains(self.join("  "), "名前を入力してください")

    def test_join_duplicate_name_does_not_crash(self):
        Player.objects.create(name="P1")
        self.assertEqual(self.join("P1").status_code, 302)

    def test_deleted_player_returns_to_join(self):
        self.join("P1")
        self.players[0].delete()
        self.assertRedirects(self.client.get(reverse("Xmas:quiz")), reverse("Xmas:join"))

    # ----- 得点 -----
    def test_every_correct_answer_gets_same_points_and_admin_excluded(self):
        self.state.start(self.q, timezone.now())
        base = timezone.now()
        order = [(self.admin_player, "B"), (self.players[2], "A"), (self.players[1], "B"),
                 (self.players[0], "B"), (self.players[3], "B"), (self.players[4], "B")]
        for i, (player, choice) in enumerate(order):
            a = Answer.objects.create(player=player, question=self.q, choice=choice)
            Answer.objects.filter(id=a.id).update(answered_at=base + timedelta(seconds=i))
        self.state.reveal()
        self.state.reveal()  # 2回押しても増えない
        self.assertEqual(self.scores(), {"P2": 10, "P1": 10, "P4": 10, "P5": 10, "P3": 0})
        self.assertNotIn("admin", self.scores())

    def test_speed_points_by_answer_order(self):
        q = self.make_question(speed_points="10,7,6,5")
        self.state.start(q, timezone.now())
        base = timezone.now()
        order = [self.admin_player, *self.players]
        choices = ["B", "B", "A", "B", "B", "B"]  # admin, P1, P2(不正解), P3, P4, P5
        for i, (player, choice) in enumerate(zip(order, choices)):
            a = Answer.objects.create(player=player, question=q, choice=choice)
            Answer.objects.filter(id=a.id).update(answered_at=base + timedelta(seconds=i))
        self.state.reveal()
        self.assertEqual(self.scores(), {"P1": 10, "P3": 7, "P4": 6, "P5": 5, "P2": 0})
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["question"]["speed_points"], [10, 7, 6, 5])
        orders = {p["name"]: p["order"] for p in data["players"]}
        self.assertEqual((orders["P1"], orders["P5"], orders["P2"]), (1, 4, None))
        self.assertEqual(q.points_for(9), 5)  # 5番目以降は最後の点

    def test_streaming_video_accepts_answers_while_playing(self):
        q = self.make_question(video="xmas/q.mp4", video_while_answering=True, time_limit=60)
        q.full_clean()  # 流しっぱなしなら止める秒数はいらない
        now = timezone.now()
        self.state.start(q, now)
        self.assertEqual(self.state.phase(now + timedelta(seconds=1)), "ready")
        self.assertEqual(self.state.video_starts_at, self.state.started_at)
        self.assertEqual(self.state.phase(now + timedelta(seconds=4)), "answering")
        with self.assertRaises(ValidationError):
            self.make_question(video_while_answering=True).full_clean()

    def test_text_answers_marked_by_admin(self):
        q = Question.objects.create(text="熟語は？", answer_type="text", answer_text="安否（あんぴ）")
        q.full_clean()
        with self.assertRaises(ValidationError):
            Question(text="x", answer_type="text").full_clean()  # 正解がない
        with self.assertRaises(ValidationError):
            Question(text="x").full_clean()  # 4択なのに選択肢がない
        self.state.start(q, timezone.now())
        self.join("P1")
        quiz = reverse("Xmas:quiz")
        self.assertEqual(self.client.post(quiz, {"text": "  "}).status_code, 400)
        self.assertEqual(self.client.post(quiz, {"text": "あんび"}).json(), {"text": "あんび"})
        self.assertEqual(self.client.post(quiz, {"text": " あんぴ "}).json(), {"text": "あんぴ"})  # 書き直せる
        Answer.objects.create(player=self.players[1], question=q, text="かんばん")
        data = self.client.get(self.state_url).json()
        self.assertEqual((data["me"]["text"], data["question"]["answer_type"]), ("あんぴ", "text"))
        self.assertNotIn("answers", data)  # 参加者には他の人の答えを見せない
        self.assertNotIn("choices", data["question"])

        self.login_staff()
        p1 = Answer.objects.get(player=self.players[0], question=q)
        answers = self.client.get(self.state_url).json()["answers"]
        self.assertEqual([a["text"] for a in answers], ["あんぴ", "かんばん"])
        r = self.client.post(self.admin_url, {"action": "mark", "answer_id": p1.id, "marked": "1"})
        self.assertEqual(r.json(), {"ok": True, "marked": True})
        self.state.reveal()
        self.assertEqual((self.scores()["P1"], self.scores()["P2"]), (10, 0))
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["question"]["answer_text"], "安否（あんぴ）")
        # 発表後に○を変えても点が付け直される
        p2 = Answer.objects.get(player=self.players[1], question=q)
        self.client.post(self.admin_url, {"action": "mark", "answer_id": p2.id, "marked": "1"})
        self.client.post(self.admin_url, {"action": "mark", "answer_id": p1.id, "marked": "0"})
        self.assertEqual((self.scores()["P1"], self.scores()["P2"]), (0, 10))

    def test_explanation_only_after_reveal(self):
        q = self.make_question(explanation="かいせつ")
        self.state.start(q, timezone.now())
        for player in self.players:
            Answer.objects.create(player=player, question=q, choice="B")
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["question"]["points"], 10)
        self.assertNotIn("explanation", data["question"])
        self.state.reveal()
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["question"]["explanation"], "かいせつ")
        self.assertEqual(set(self.scores().values()), {10})

    def test_scores_add_up_and_replay_only_cancels_that_question(self):
        second = self.make_question(points=20)
        for q in (self.q, second):
            self.state.start(q, timezone.now())
            Answer.objects.create(player=self.players[0], question=q, choice="B")
            self.state.reveal()
        self.state.wait()
        self.assertEqual(self.scores()["P1"], 30)
        self.state.start(self.q, timezone.now())
        self.assertEqual(self.scores()["P1"], 20)

    # ----- 状態API -----
    def test_correct_answer_hidden_until_reveal(self):
        self.join("P1")
        self.state.start(self.q, timezone.now())
        self.answer("B")
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["phase"], "answering")
        self.assertEqual(data["me"]["choice"], "B")
        self.assertNotIn("correct", data["question"])
        self.assertFalse({"choice", "is_correct", "points"} & set(data["players"][0]))
        self.state.refresh_from_db()
        self.state.reveal()
        data = self.client.get(self.state_url).json()
        self.assertEqual(data["question"]["correct"], "B")

    def test_pages_work_without_state(self):
        QuizState.objects.all().delete()
        self.assertEqual(self.client.get(reverse("Xmas:pc")).status_code, 200)
        self.assertEqual(self.client.get(self.state_url).json()["phase"], "waiting")

    # ----- 回答 -----
    def test_answer_rules(self):
        self.assertEqual(self.answer("B").status_code, 403)
        self.join("P1")
        self.assertEqual(self.answer("B").status_code, 409)
        self.state.start(self.q, timezone.now())
        self.assertEqual(self.answer("Z").status_code, 400)
        self.assertEqual(self.answer("A").json(), {"choice": "A"})
        self.assertEqual(self.answer("B").json(), {"choice": "A"})  # 最初の回答が有効
        QuizState.objects.update(started_at=timezone.now() - timedelta(seconds=60))
        self.join("P2")
        self.assertEqual(self.answer("B").status_code, 409)

    # ----- 選択肢の画像 -----
    def test_choice_images_shown_with_choices_and_replaced_files_removed(self):
        png = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06"
               b"\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f\x00\x00\x01\x01\x00"
               b"\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82")
        self.q.choice_b_image = SimpleUploadedFile("ao.png", png)
        self.q.save()
        old = self.q.choice_b_image.name
        self.state.start(self.q, timezone.now())
        images = self.client.get(self.state_url).json()["question"]["images"]
        self.assertTrue(images["B"].endswith(".png"))
        self.assertNotIn("ao", images["B"])
        self.assertIsNone(images["A"])
        self.q.choice_b_image = SimpleUploadedFile("ki.png", png)
        self.q.save()
        self.assertFalse(self.q.choice_b_image.storage.exists(old))

    # ----- 動画 -----
    def test_video_phases(self):
        q = self.make_question(
            video=SimpleUploadedFile("kotae.mp4", b"x"), video_seconds=5, time_limit=10
        )
        self.assertNotIn("kotae", q.video.name)
        now = timezone.now()
        self.state.start(q, now)
        at = lambda s: self.state.phase(now + timedelta(seconds=s))
        self.assertEqual([at(0), at(4), at(9), at(19)], ["ready", "video", "answering", "closed"])
        data = self.client.get(self.state_url).json()
        self.assertNotIn("choices", data["question"])
        self.join("P1")
        self.assertEqual(self.answer("B").status_code, 409)

    # ----- 設定画面 -----
    def test_admin_requires_staff(self):
        for url in (self.admin_url, reverse("Xmas:question_new")):
            self.assertEqual(self.client.get(url).status_code, 302)
        self.client.post(self.admin_url, {"action": "add_player", "name": "X"})
        self.assertFalse(Player.objects.filter(name="X").exists())

    def test_admin_flow(self):
        self.login_staff()
        post = lambda **data: self.client.post(self.admin_url, data)
        post(action="add_player", name="新人")
        post(action="add_player", name="新人")
        self.assertEqual(Player.objects.filter(name="新人").count(), 1)
        post(action="adjust", player_id=self.players[0].id, diff=5)
        post(action="adjust", player_id=self.players[0].id, diff=-1)
        self.assertEqual(self.scores()["P1"], 4)
        phase = lambda: self.client.get(self.state_url).json()["phase"]
        for action, expected in [("start", "answering"), ("close", "closed"),
                                 ("answer_video", "answer_video"), ("reveal", "result"),
                                 ("wait", "waiting")]:
            post(action=action, question_id=self.q.id)
            self.assertEqual(phase(), expected)
        post(action="reveal")  # 問題がないときに押しても落ちない
        self.assertEqual(self.client.get(self.admin_url).status_code, 200)
        post(action="final")
        self.assertEqual(phase(), "final")
        post(action="set_total", total=5)
        post(action="set_total", total=0)  # 範囲外は変えない
        self.assertEqual(self.client.get(self.state_url).json()["count"]["total"], 5)
        # 設定のボタンでは、進行の「先に出題して」が出ない
        response = self.client.post(self.admin_url, {"action": "add_player", "name": "二人目"}, follow=True)
        self.assertNotContains(response, "先に問題を出題してください")
        post(action="reset")
        data = self.client.get(self.state_url).json()
        self.assertEqual(set(self.scores().values()), {0})
        self.assertEqual((data["phase"], data["count"]["asked"]), ("waiting", 0))

    def test_dock_for_esp32_host(self):
        self.login_staff()
        self.assertNotContains(self.client.get(self.admin_url), 'id="app-close"')
        response = self.client.get(self.admin_url + "?dock=640")
        self.assertContains(response, "--dock-width: 640px")
        self.assertContains(response, 'id="app-close"')
        # ボタン操作や問題の編集に移っても左の空きは残る
        self.assertContains(self.client.get(self.admin_url), "--dock-width: 640px")
        self.assertContains(self.client.get(reverse("Xmas:question_new")), "--dock-width: 640px")
        self.assertContains(self.client.get(self.admin_url + "?dock=99999"), "--dock-width: 900px")
        # 閉じるボタンで解除
        r = self.client.post(self.admin_url, {"action": "undock"})
        self.assertEqual(r.json()["title"], "XMAS_CLOSE")
        self.assertNotContains(self.client.get(self.admin_url), 'id="app-close"')

    def test_question_count(self):
        second = self.make_question()
        count = lambda: self.client.get(self.state_url).json()["count"]
        self.assertEqual(count(), {"asked": 0, "total": 10, "number": None})
        self.state.start(self.q, timezone.now())
        self.assertEqual(count(), {"asked": 1, "total": 10, "number": 1})
        self.state.start(second, timezone.now())
        self.state.start(self.q, timezone.now())  # 出し直しは数えない
        self.assertEqual(count(), {"asked": 2, "total": 10, "number": 1})
        self.state.final()
        data = self.client.get(self.state_url).json()
        self.assertEqual((data["phase"], data["count"]["number"]), ("final", None))
        self.assertNotIn("question", data)
        self.state.start(second, timezone.now())  # 出題すると最終発表は消える
        self.assertEqual(self.client.get(self.state_url).json()["phase"], "answering")

    def test_question_form(self):
        self.login_staff()
        data = {"text": "動画の問題", "choice_a": "1", "choice_b": "2", "choice_c": "3",
                "choice_d": "4", "correct": "A", "time_limit": 10, "points": 30,
                "answer_type": "choice"}
        url = reverse("Xmas:question_new")
        response = self.client.post(url, {**data, "video": SimpleUploadedFile("a.mp4", b"x")})
        self.assertContains(response, "動画を見せる秒数を入力してください")
        response = self.client.post(url, {**data, "video": SimpleUploadedFile("a.html", b"x"), "video_seconds": 3})
        self.assertEqual(response.status_code, 200)
        self.client.post(url, {**data, "video": SimpleUploadedFile("a.mp4", b"x"), "video_seconds": 3})
        q = Question.objects.get(text="動画の問題")
        self.assertEqual((q.points, q.video_seconds), (30, 3))

        storage, old = q.video.storage, q.video.name
        edit = reverse("Xmas:question_edit", args=[q.id])
        self.client.post(edit, {**data, "video": SimpleUploadedFile("b.mp4", b"y"), "video_seconds": 3})
        q.refresh_from_db()
        self.assertFalse(storage.exists(old))
        self.assertTrue(storage.exists(q.video.name))
