import json
from django.contrib.admin.views.decorators import staff_member_required
from django.core.exceptions import ValidationError
from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.http import require_GET, require_POST
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from django.db import transaction, IntegrityError
from .models import BingoGame, BingoNumber, BingoCard
from .services import get_game, state_payload, start_next_round, reroll_cards, reveal_card, reset_game


@staff_member_required
@never_cache
def admin_page(request):
    get_game()
    return render(request, "bingo/admin.html")


@never_cache
@ensure_csrf_cookie
def tv_page(request):
    get_game()
    return render(request, "bingo/tv.html")


@staff_member_required
@never_cache
@require_GET
def admin_state(request):
    return JsonResponse(state_payload(get_game(), include_secrets=True))


@never_cache
@require_GET
def tv_state(request):
    return JsonResponse(state_payload(get_game(), include_secrets=False))


def _body(request):
    try:
        return json.loads(request.body.decode("utf-8") or "{}")
    except (ValueError, UnicodeDecodeError):
        return {}


@staff_member_required
@require_POST
def set_next_mode(request):
    data = _body(request)
    mode = data.get("mode")
    allowed = {choice[0] for choice in BingoGame._meta.get_field("next_mode").choices}
    if mode not in allowed:
        return JsonResponse({"error": "モードが正しくありません。"}, status=400)
    game = get_game()
    game.next_mode = mode
    game.save(update_fields=["next_mode", "updated_at"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def set_ranges(request):
    data = _body(request)
    game = get_game()
    pinball_range = data.get("pinball_range", game.pinball_range)
    half_range = data.get("half_range", game.half_range)
    if pinball_range not in {"1-15", "16-30", "31-45", "46-60", "61-75"}:
        return JsonResponse({"error": "ピンボール範囲が正しくありません。"}, status=400)
    if half_range not in {"1-35", "36-75"}:
        return JsonResponse({"error": "ハーフ範囲が正しくありません。"}, status=400)
    game.pinball_range, game.half_range = pinball_range, half_range
    game.save(update_fields=["pinball_range", "half_range", "updated_at"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def add_number(request):
    data = _body(request)
    try:
        number = int(data.get("number"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "番号を入力してください。"}, status=400)
    if not 1 <= number <= 75:
        return JsonResponse({"error": "番号は1～75です。"}, status=400)
    obj, created = BingoNumber.objects.get_or_create(number=number, defaults={"enabled": True})
    if not created:
        obj.enabled = True
        obj.save(update_fields=["enabled"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def toggle_number(request):
    data = _body(request)
    try:
        number = int(data.get("number"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "番号が正しくありません。"}, status=400)
    obj = BingoNumber.objects.filter(number=number).first()
    if not obj:
        return JsonResponse({"error": "番号が見つかりません。"}, status=404)
    if obj.enabled and obj.draws.exists():
        return JsonResponse({"error": "抽選済み番号は無効化できません。履歴をリセットしてください。"}, status=400)
    if obj.enabled and BingoCard.objects.filter(game=get_game(), number=number, is_revealed=False).exists():
        return JsonResponse({"error": "現在カードに割り当て中です。先にカードを再配置してください。"}, status=400)
    obj.enabled = not obj.enabled
    obj.save(update_fields=["enabled"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def start_round(request):
    try:
        start_next_round()
    except ValidationError as exc:
        return JsonResponse({"error": "; ".join(exc.messages)}, status=400)
    return JsonResponse({"ok": True})


@require_POST
def tv_reroll(request):
    """テレビ画面用。1枚開いた後だけ次のカード配置を許可する。"""
    game = get_game()
    if not BingoCard.objects.filter(game=game, is_revealed=True).exists():
        return JsonResponse({"error": "先にカードを1枚開いてください。"}, status=400)
    try:
        reroll_cards()
    except ValidationError as exc:
        return JsonResponse({"error": "; ".join(exc.messages)}, status=400)
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def reroll(request):
    try:
        reroll_cards()
    except ValidationError as exc:
        return JsonResponse({"error": "; ".join(exc.messages)}, status=400)
    return JsonResponse({"ok": True})


@require_POST
def tv_reveal(request, slot):
    if slot not in (1, 2, 3, 4):
        return JsonResponse({"error": "カード番号が正しくありません。"}, status=400)
    try:
        game, card = reveal_card(slot)
    except (ValidationError, BingoGame.DoesNotExist, BingoCard.DoesNotExist, IntegrityError) as exc:
        message = "; ".join(exc.messages) if isinstance(exc, ValidationError) else "カードを開けませんでした。"
        return JsonResponse({"error": message}, status=400)
    return JsonResponse({"ok": True, "slot": card.slot, "number": card.number})


@staff_member_required
@require_POST
def reset(request):
    reset_game()
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def set_number_state(request):
    data = _body(request)
    try:
        number = int(data.get("number"))
        enabled = bool(data.get("enabled"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "入力が正しくありません。"}, status=400)
    if not 1 <= number <= 75:
        return JsonResponse({"error": "番号は1～75です。"}, status=400)
    obj, _ = BingoNumber.objects.get_or_create(number=number)
    if not enabled and obj.draws.exists():
        return JsonResponse({"error": "抽選済み番号は無効化できません。"}, status=400)
    if not enabled and BingoCard.objects.filter(game=get_game(), number=number, is_revealed=False).exists():
        return JsonResponse({"error": "現在カードに割り当て中です。先にカードを再配置してください。"}, status=400)
    obj.enabled = enabled
    obj.save(update_fields=["enabled"])
    return JsonResponse({"ok": True})
