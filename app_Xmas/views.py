from django.conf import settings
from django.contrib import messages
from django.contrib.admin.views.decorators import staff_member_required
from django.db.models import F
from django.http import Http404, JsonResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.utils import timezone
from django.views.decorators.cache import never_cache

from .forms import QuestionForm
from .models import Answer, Data, Link, Player, Question, QuizState


def _current_player(request):
    player_id = request.session.get("player_id")
    return Player.objects.filter(id=player_id).first() if player_id else None


def join_view(request):
    error = None
    name = ""

    if request.method == "POST":
        name = request.POST.get("name", "").strip()
        player = Player.objects.filter(name=name).first() if name else None
        if player:
            request.session["player_id"] = player.id
            return redirect("Xmas:quiz")
        error = f"「{name}」は登録されていません" if name else "名前を入力してください"

    return render(request, "app_Xmas/join.html", {"error": error, "name": name})


def player_logout_view(request):
    request.session.pop("player_id", None)
    return redirect("Xmas:join")


@never_cache
def pc_view(request):
    # Spotifyの接続はbingoのTV画面と同じセッションを使う
    return render(request, "app_Xmas/pc.html", {
        "spotify_configured": bool(settings.SPOTIFY_CLIENT_ID and settings.SPOTIFY_CLIENT_SECRET),
        "spotify_connected": bool(request.session.get("spotify_refresh_token")),
    })


def _iso(value):
    return value.isoformat() if value else None


@never_cache
def pc_state_api(request):
    """TV・スマホ・設定画面が1秒ごとに読む状態。正解は発表まで含めない"""
    now = timezone.now()
    state = QuizState.objects.select_related("current_question").first()
    phase = state.phase(now) if state else "waiting"
    q = state.current_question if state else None
    revealed = phase == "result"

    answers = {
        a.player_id: a for a in Answer.objects.filter(question=q).select_related("question", "player")
    } if q else {}

    players = []
    participants = list(Player.objects.participants().with_score())
    # 何番目に正解したか（早い順の点の問題で使う）
    participant_ids = {p.id for p in participants}
    fastest = [
        a.player_id for a in sorted(answers.values(), key=lambda a: (a.answered_at, a.id))
        if revealed and a.is_correct and a.player_id in participant_ids
    ]
    for p in participants:
        answer = answers.get(p.id)
        item = {
            "id": p.id,
            "name": p.name,
            "score": p.score,
            "rank": 1 + sum(other.score > p.score for other in participants),
            "answered": bool(answer),
        }
        if revealed:
            item.update({
                "choice": answer.choice if answer else None,
                "is_correct": bool(answer) and answer.is_correct,
                "text": answer.text if answer else None,
                "points": answer.points if answer else 0,
                "order": fastest.index(p.id) + 1 if p.id in fastest else None,
            })
        players.append(item)

    data = {
        "status": "ok" if q else "no_question",
        "phase": phase,
        "server_now": now.isoformat(),
        "players": players,
        "count": {
            "asked": state.asked_count if state else 0,
            "total": state.total_questions if state else 10,
            "number": state.question_number if state else None,
        },
    }

    me = _current_player(request)
    if me:
        data["me"] = {
            "id": me.id,
            "name": me.name,
            "choice": answers[me.id].choice if me.id in answers else None,
            "text": answers[me.id].text if me.id in answers else None,
        }

    if q:
        data.update({
            "video_starts_at": _iso(state.video_starts_at),
            "answer_starts_at": _iso(state.started_at),
            "ends_at": _iso(state.ends_at),
        })
        question = {
            "id": q.id,
            "text": q.text,
            "time_limit": q.time_limit,
            "answer_type": q.answer_type,
            "points": q.points,
            "speed_points": q.speed_point_list,
            "video_while_answering": q.video_while_answering,
            "video": q.video.url if q.video else None,
            "video_seconds": q.video_seconds,
            "has_answer_video": bool(q.answer_video),
        }
        # 動画を見ている間は選択肢も見せない
        if phase not in ("ready", "video") and not q.is_text:
            question["choices"] = {
                "A": q.choice_a, "B": q.choice_b, "C": q.choice_c, "D": q.choice_d,
            }
            question["images"] = q.choice_images()
        if phase in ("answer_video", "result"):
            question["answer_video"] = q.answer_video.url if q.answer_video else None
        if revealed:
            question["correct"] = q.correct
            question["explanation"] = q.explanation
            question["answer_text"] = q.answer_text
        # 設定画面で○を付けるため、入力問題の答えは管理者にだけ発表前から見せる
        if q.is_text and request.user.is_staff:
            data["answers"] = [
                {"id": a.id, "name": a.player.name, "text": a.text, "marked": a.marked}
                for a in sorted(answers.values(), key=lambda a: (a.answered_at, a.id))
                if a.player_id in participant_ids
            ]
        data["question"] = question

    return JsonResponse(data)


def quiz_view(request):
    player = _current_player(request)

    if request.method == "POST":
        if not player:
            return JsonResponse({"error": "もう一度名前を入力してください"}, status=403)
        state = QuizState.objects.select_related("current_question").first()
        if not state or state.phase(timezone.now()) != "answering":
            return JsonResponse({"error": "回答の受付は終わりました"}, status=409)
        q = state.current_question

        if q.is_text:
            # 入力問題は締め切りまで書き直せる
            text = request.POST.get("text", "").strip()
            if not text:
                return JsonResponse({"error": "答えを入力してください"}, status=400)
            if len(text) > 50:
                return JsonResponse({"error": "50文字までで入力してください"}, status=400)
            answer, created = Answer.objects.get_or_create(
                player=player, question=q, defaults={"text": text}
            )
            if not created and answer.text != text:
                answer.text = text
                answer.marked = False
                answer.save(update_fields=["text", "marked"])
            return JsonResponse({"text": answer.text})

        choice = request.POST.get("choice")
        if choice not in ("A", "B", "C", "D"):
            return JsonResponse({"error": "選択肢が正しくありません"}, status=400)
        answer, _ = Answer.objects.get_or_create(
            player=player, question=q, defaults={"choice": choice}
        )
        return JsonResponse({"choice": answer.choice})

    if not player:
        request.session.pop("player_id", None)
        return redirect("Xmas:join")
    return render(request, "app_Xmas/quiz.html", {"player": player})


DOCK_SESSION_KEY = "xmas_dock"
CLOSE_TITLE = "XMAS_CLOSE"  # ESP32 TCP Host はこのタイトルになったらTVと設定画面を閉じる


def _dock_width(request):
    """ESP32 TCP Host から ?dock=<幅> で開かれたら、その幅だけ左を空ける。

    ボタン操作や問題の編集で画面が変わっても崩れないよう、セッションに覚えておく（?dock=0で解除）。
    """
    dock = request.GET.get("dock")
    if dock is not None:
        width = min(int(dock), 900) if dock.isascii() and dock.isdigit() else 0
        if width:
            request.session[DOCK_SESSION_KEY] = width
        else:
            request.session.pop(DOCK_SESSION_KEY, None)
    return request.session.get(DOCK_SESSION_KEY, 0)


CONTROL_ACTIONS = {
    "start", "wait", "final", "reset", "set_total",
    "open_answers", "close", "answer_video", "reveal",
}


def _control_quiz(request, action, state):
    """クイズ進行のボタン"""
    now = timezone.now()
    if action == "start":
        state.start(get_object_or_404(Question, id=request.POST.get("question_id")), now)
    elif action == "wait":
        state.wait()
    elif action == "final":
        state.final()
    elif action == "reset":
        state.reset()
        messages.success(request, "得点・回答・出題数をリセットしました")
    elif action == "set_total":
        try:
            total = int(request.POST.get("total", ""))
        except ValueError:
            total = 0
        if 1 <= total <= 100:
            state.total_questions = total
            state.save()
        else:
            messages.error(request, "問題数は1〜100で入力してください")
    elif not state.current_question:
        messages.error(request, "先に問題を出題してください")
    elif action == "open_answers":
        # 動画の途中でも回答に進む
        if state.phase(now) in ("ready", "video"):
            state.started_at = now
            state.save()
    elif action == "close":
        state.is_accepting = False
        state.save()
    elif action == "answer_video":
        state.is_accepting = False
        state.show_answer = False
        state.show_answer_video = True
        state.save()
    elif action == "reveal":
        state.reveal()


def _change_settings(request, action):
    """参加者・得点・問題・サプライズの設定"""
    if action == "add_player":
        name = request.POST.get("name", "").strip()
        if not name:
            messages.error(request, "名前を入力してください")
        elif len(name) > 50:
            messages.error(request, "名前は50文字までです")
        elif Player.objects.filter(name=name).exists():
            messages.error(request, f"「{name}」はすでに登録されています")
        else:
            Player.objects.create(name=name)
            messages.success(request, f"「{name}」を追加しました")
    elif action == "delete_player":
        get_object_or_404(
            Player.objects.participants(), id=request.POST.get("player_id")
        ).delete()
    elif action == "delete_question":
        get_object_or_404(Question, id=request.POST.get("question_id")).delete()
    elif action == "toggle_surprise":
        data = Data.objects.first() or Data(surprise=False)
        data.surprise = not data.surprise
        data.save()


@staff_member_required
def adminpage(request):
    state, _ = QuizState.objects.get_or_create(id=1)

    if request.method == "POST":
        action = request.POST.get("action", "")

        if action == "adjust":
            try:
                diff = int(request.POST.get("diff", ""))
            except ValueError:
                return JsonResponse({"error": "点数が正しくありません"}, status=400)
            if abs(diff) > 1000:
                return JsonResponse({"error": "点数が大きすぎます"}, status=400)
            player = get_object_or_404(
                Player.objects.participants(), id=request.POST.get("player_id")
            )
            Player.objects.filter(id=player.id).update(adjustment=F("adjustment") + diff)
            return JsonResponse({"ok": True})

        if action == "undock":
            # ソフトの「閉じる」: 次にふつうのブラウザで開いたときは左を空けない
            request.session.pop(DOCK_SESSION_KEY, None)
            return JsonResponse({"ok": True, "title": CLOSE_TITLE})

        if action == "mark":
            # 入力問題の答えに○を付ける／外す。発表後に変えたら点も付け直す
            answer = get_object_or_404(
                Answer, id=request.POST.get("answer_id"), question=state.current_question
            )
            answer.marked = request.POST.get("marked") == "1"
            answer.save(update_fields=["marked"])
            if state.phase(timezone.now()) == "result":
                state.score()
            return JsonResponse({"ok": True, "marked": answer.marked})

        if action in CONTROL_ACTIONS:
            _control_quiz(request, action, state)
        else:
            _change_settings(request, action)
        return redirect("Xmas:admin")

    data = Data.objects.first()
    return render(request, "app_Xmas/admin.html", {
        "dock_width": _dock_width(request),
        "state": state,
        "questions": [
            # 出題済みなら第何問として出したか
            (q, state.asked_ids.index(q.id) + 1 if q.id in state.asked_ids else None)
            for q in Question.objects.order_by("id")
        ],
        "surprise": bool(data and data.surprise),
        "surprise_players": Player.objects.participants().order_by("id"),
    })


@staff_member_required
def question_edit(request, question_id=None):
    question = get_object_or_404(Question, id=question_id) if question_id else None
    form = QuestionForm(request.POST or None, request.FILES or None, instance=question)
    if request.method == "POST" and form.is_valid():
        form.save()
        messages.success(request, "問題を保存しました")
        return redirect("Xmas:admin")
    return render(request, "app_Xmas/question_edit.html", {
        "form": form, "question": question, "dock_width": _dock_width(request),
    })


def main_page(request):
    links = Link.objects.all()
    links = links.order_by("rank").distinct()  # 重複を排除して並べ替え

    return render(request, 'app_Xmas/main.html', {'links': links})

def surprisebox_view(request, name):
    data = Data.objects.first()
    try:
        player = Player.objects.get(name=name)
    except Player.DoesNotExist:
        raise Http404("指定されたプレイヤーが存在しません")
    if data and data.surprise:
        return render(request, "app_Xmas/surprisebox.html", {"player": player})
    else:
        return render(request, "app_Xmas/surprisebox_false.html", {"player": player})
