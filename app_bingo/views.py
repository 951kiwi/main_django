import json
import re
from pathlib import Path
from django.contrib.admin.views.decorators import staff_member_required
from django.core.exceptions import ValidationError
from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.http import require_GET, require_POST
from django.views.decorators.cache import never_cache
from django.views.decorators.csrf import ensure_csrf_cookie
from django.db import transaction, IntegrityError
from .models import BingoGame, BingoNumber, BingoCard, BingoDraw, BingoParticipant, BingoParticipantCard
from .services import get_game, state_payload, start_next_round, reroll_cards, reveal_card, reset_game, drawn_this_set


@staff_member_required
@never_cache
def admin_page(request):
    get_game()
    # ESP32 TCP Host opens this page with ?dock=<width> and sits on the left of it.
    dock = request.GET.get("dock", "")
    dock_width = min(int(dock), 900) if dock.isascii() and dock.isdigit() else 0
    return render(request, "bingo/admin.html", {"dock_width": dock_width})


@never_cache
@ensure_csrf_cookie
def tv_page(request):
    get_game()
    client_id, client_secret = _spotify_credentials()
    return render(request, "bingo/tv.html", {
        "spotify_configured": bool(client_id and client_secret),
        "spotify_connected": bool(request.session.get("spotify_refresh_token")),
    })


@staff_member_required
@never_cache
@require_GET
def admin_state(request):
    payload = state_payload(get_game(), include_secrets=True)
    payload["participant_data"] = _participants_payload()
    payload["card_catalog"] = _load_card_catalog()
    return JsonResponse(payload)


@never_cache
@require_GET
def tv_state(request):
    payload = state_payload(get_game(), include_secrets=False)
    payload["participant_display"] = _participants_payload(display_only=True)
    return JsonResponse(payload)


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
    """未抽選なら残りリロードを消費し、抽選後（カードを開いた／ピンボールで落とした）ならリロード 0 でも DEFAULT の次のカードセットへ進む。"""
    game = get_game()
    from_pinball = bool(_body(request).get("from_pinball"))
    advance_to_default = drawn_this_set(game) or (from_pinball and game.active_mode == "pinball")
    try:
        game = reroll_cards(consume_reload=not advance_to_default, force_default=advance_to_default)
    except ValidationError as exc:
        return JsonResponse({"error": "; ".join(exc.messages)}, status=400)
    return JsonResponse({"ok": True, "reloads_remaining": game.reloads_remaining,
                         "advanced": advance_to_default})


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
    """管理画面から抽選履歴を手動で追加・取り消しする。"""
    data = _body(request)
    try:
        number = int(data.get("number"))
        drawn = data.get("drawn")
        if not isinstance(drawn, bool):
            raise ValueError
    except (TypeError, ValueError):
        return JsonResponse({"error": "番号または抽選状態が正しくありません。"}, status=400)
    if not 1 <= number <= 75:
        return JsonResponse({"error": "番号は1～75です。"}, status=400)
    game = get_game()
    number_obj, _ = BingoNumber.objects.get_or_create(number=number)
    if drawn:
        BingoDraw.objects.get_or_create(
            game=game,
            number=number_obj,
            defaults={"card_slot": 0, "mode": game.active_mode},
        )
    else:
        BingoDraw.objects.filter(game=game, number=number_obj).delete()
    return JsonResponse({"ok": True, "number": number, "drawn": drawn})


# Spotify now-playing screen (separate from the bingo game)
import os
import secrets
import time
from urllib.parse import urlencode
import requests
from django.conf import settings
from django.shortcuts import redirect
from django.urls import reverse

SPOTIFY_AUTHORIZE = "https://accounts.spotify.com/authorize"
SPOTIFY_TOKEN = "https://accounts.spotify.com/api/token"
SPOTIFY_API = "https://api.spotify.com/v1"


def _spotify_credentials():
    return (getattr(settings, "SPOTIFY_CLIENT_ID", ""), getattr(settings, "SPOTIFY_CLIENT_SECRET", ""))


@never_cache
def spotify_screensaver(request):
    client_id, client_secret = _spotify_credentials()
    connected = bool(request.session.get("spotify_refresh_token"))
    return render(request, "bingo/spotify_screensaver.html", {
        "spotify_configured": bool(client_id and client_secret),
        "spotify_connected": connected,
    })


@never_cache
def spotify_connect(request):
    client_id, client_secret = _spotify_credentials()
    if not client_id or not client_secret:
        return render(request, "bingo/spotify_screensaver.html", {"spotify_configured": False, "spotify_connected": False})
    state = secrets.token_urlsafe(24)
    request.session["spotify_oauth_state"] = state
    redirect_uri = getattr(settings, "SPOTIFY_REDIRECT_URI", "") or request.build_absolute_uri(reverse("app_bingo:spotify_callback"))
    params = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": redirect_uri,
        "scope": "user-read-currently-playing user-read-playback-state",
        "state": state,
        "show_dialog": "true",
    }
    return redirect(SPOTIFY_AUTHORIZE + "?" + urlencode(params))


@never_cache
def spotify_callback(request):
    if request.GET.get("error"):
        return redirect("app_bingo:spotify_screensaver")
    state = request.GET.get("state", "")
    expected = request.session.pop("spotify_oauth_state", "")
    code = request.GET.get("code", "")
    if not state or not secrets.compare_digest(state, expected) or not code:
        return JsonResponse({"error": "Spotify認証を確認できませんでした。もう一度接続してください。"}, status=400)
    client_id, client_secret = _spotify_credentials()
    redirect_uri = getattr(settings, "SPOTIFY_REDIRECT_URI", "") or request.build_absolute_uri(reverse("app_bingo:spotify_callback"))
    try:
        response = requests.post(SPOTIFY_TOKEN, data={
            "grant_type": "authorization_code", "code": code,
            "redirect_uri": redirect_uri, "client_id": client_id,
            "client_secret": client_secret,
        }, timeout=15)
        response.raise_for_status()
        token_data = response.json()
        request.session["spotify_access_token"] = token_data["access_token"]
        request.session["spotify_token_expires_at"] = int(time.time()) + int(token_data.get("expires_in", 3600))
        if token_data.get("refresh_token"):
            request.session["spotify_refresh_token"] = token_data["refresh_token"]
    except (requests.RequestException, KeyError, ValueError):
        return JsonResponse({"error": "Spotifyのトークン取得に失敗しました。Client ID・Secret・Redirect URIを確認してください。"}, status=502)
    return redirect("app_bingo:spotify_screensaver")


def _spotify_access_token(request):
    token = request.session.get("spotify_access_token")
    expires_at = int(request.session.get("spotify_token_expires_at", 0))
    if token and time.time() < expires_at - 60:
        return token
    refresh_token = request.session.get("spotify_refresh_token")
    client_id, client_secret = _spotify_credentials()
    if not refresh_token or not client_id or not client_secret:
        return None
    try:
        response = requests.post(SPOTIFY_TOKEN, data={
            "grant_type": "refresh_token", "refresh_token": refresh_token,
            "client_id": client_id, "client_secret": client_secret,
        }, timeout=15)
        response.raise_for_status()
        data = response.json()
        request.session["spotify_access_token"] = data["access_token"]
        request.session["spotify_token_expires_at"] = int(time.time()) + int(data.get("expires_in", 3600))
        if data.get("refresh_token"):
            request.session["spotify_refresh_token"] = data["refresh_token"]
        return data["access_token"]
    except (requests.RequestException, KeyError, ValueError):
        return None


@never_cache
@require_GET
def spotify_now_playing(request):
    token = _spotify_access_token(request)
    if not token:
        return JsonResponse({"connected": False, "playing": False})
    try:
        response = requests.get(
            SPOTIFY_API + "/me/player/currently-playing",
            headers={"Authorization": "Bearer " + token}, timeout=12,
        )
        if response.status_code == 204:
            return JsonResponse({"connected": True, "playing": False})
        if response.status_code == 401:
            request.session.pop("spotify_access_token", None)
            return JsonResponse({"connected": False, "playing": False, "error": "再接続が必要です"})
        response.raise_for_status()
        data = response.json()
        item = data.get("item") or {}
        artists = item.get("artists") or []
        album = item.get("album") or {}
        images = album.get("images") or []
        return JsonResponse({
            "connected": True,
            "playing": bool(data.get("is_playing")),
            "track": item.get("name", ""),
            "artist": ", ".join(a.get("name", "") for a in artists),
            "album": album.get("name", ""),
            "image": images[0].get("url", "") if images else "",
            "url": (item.get("external_urls") or {}).get("spotify", ""),
            "progress_ms": data.get("progress_ms") or 0,
            "duration_ms": item.get("duration_ms") or 0,
        })
    except (requests.RequestException, ValueError):
        return JsonResponse({"connected": True, "playing": False, "error": "Spotifyから再生情報を取得できません"})


@require_POST
def tv_pinball_drop(request):
    """ピンボールで落ちたポケット番号を実際のビンゴ抽選として記録する。"""
    data = _body(request)
    try:
        number = int(data.get("number"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "ポケット番号が正しくありません。"}, status=400)
    if not 1 <= number <= 75:
        return JsonResponse({"error": "番号は1～75です。"}, status=400)
    with transaction.atomic():
        game = BingoGame.objects.select_for_update().get(pk=1)
        if game.active_mode != "pinball":
            return JsonResponse({"error": "現在のモードはピンボールではありません。"}, status=400)
        try:
            low, high = {"1-15": (1, 15), "16-30": (16, 30), "31-45": (31, 45),
                         "46-60": (46, 60), "61-75": (61, 75)}[game.pinball_range]
        except KeyError:
            low, high = 1, 15
        if not low <= number <= high:
            return JsonResponse({"error": "範囲外のポケットです。"}, status=400)
        number_obj = BingoNumber.objects.select_for_update().filter(number=number, enabled=True).first()
        if not number_obj:
            return JsonResponse({"error": "この番号は抽選対象外です。"}, status=400)
        if BingoDraw.objects.filter(game=game, number=number_obj).exists():
            return JsonResponse({"error": "そのポケットはすでに埋まっています。"}, status=409)
        BingoDraw.objects.create(game=game, number=number_obj, card_slot=0, mode="pinball")
    return JsonResponse({"ok": True, "number": number})


def _load_card_catalog():
    candidates = [
        Path(settings.MEDIA_ROOT) / "bingo_card.txt",
        Path(settings.MEDIA_ROOT) / "bingo" / "bingo_card.txt",
        Path(settings.BASE_DIR) / "media" / "bingo_card.txt",
    ]
    file_path = next((path for path in candidates if path.is_file()), candidates[0])
    if not file_path.is_file():
        return {"cards": [], "error": "カードファイルが見つかりません。配置先: " + str(candidates[0])}
    cards, errors = [], []
    for line_no, raw in enumerate(file_path.read_text(encoding="utf-8-sig").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        try:
            values = [int(p.strip()) for p in re.split(r"[,，]", line)]
        except ValueError:
            errors.append(f"{line_no}行目: 数字以外が含まれています")
            continue
        if len(values) != 26:
            errors.append(f"{line_no}行目: カード番号+25マスの26項目が必要です")
            continue
        card_no, nums = values[0], values[1:]
        if card_no <= 0 or nums[12] != 0 or any(n < 0 or n > 75 for i, n in enumerate(nums) if i != 12):
            errors.append(f"{line_no}行目: カード番号または数字、中央FREEマスが不正です")
            continue
        cards.append({"card_number": card_no, "numbers": nums})
    return {"cards": cards, "error": "; ".join(errors)}


def _card_result(numbers, drawn):
    marked = [n == 0 or n in drawn for n in numbers]
    lines = [list(range(r * 5, r * 5 + 5)) for r in range(5)]
    lines += [[c + r * 5 for r in range(5)] for c in range(5)]
    lines += [[i * 6 for i in range(5)], [4 + i * 4 for i in range(5)]]
    bingo = sum(all(marked[i] for i in line) for line in lines)
    reach = sum(sum(marked[i] for i in line) == 4 for line in lines)
    return {"bingo": bingo, "reach": reach, "marked": marked}


def _participants_payload(display_only=False):
    drawn = set(BingoDraw.objects.filter(game=get_game()).values_list("number__number", flat=True))
    result = []
    for person in BingoParticipant.objects.prefetch_related("cards"):
        cards, total_bingo, total_reach = [], 0, 0
        for card in person.cards.all():
            status = _card_result(card.numbers, drawn)
            total_bingo += status["bingo"]
            total_reach += status["reach"]
            if not display_only or card.show_on_tv:
                cards.append({"id": card.pk, "card_number": card.card_number, "numbers": card.numbers,
                              "show_on_tv": card.show_on_tv, **status})
        if not display_only or cards:
            result.append({"id": person.pk, "name": person.name, "bingo": total_bingo,
                           "reach": total_reach, "cards": cards})
    return result


@staff_member_required
@require_POST
def participant_add(request):
    name = str(_body(request).get("name", "")).strip()
    if not name:
        return JsonResponse({"error": "参加者名を入力してください。"}, status=400)
    person = BingoParticipant.objects.create(name=name[:80])
    return JsonResponse({"ok": True, "id": person.pk})


@staff_member_required
@require_POST
def participant_delete(request, participant_id):
    person = BingoParticipant.objects.filter(pk=participant_id).first()
    if not person:
        return JsonResponse({"error": "参加者が見つかりません。"}, status=404)
    person.delete()
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def participant_card_add(request, participant_id):
    person = BingoParticipant.objects.filter(pk=participant_id).first()
    if not person:
        return JsonResponse({"error": "参加者が見つかりません。"}, status=404)
    if person.cards.count() >= 3:
        return JsonResponse({"error": "1人に登録できるカードは最大3枚です。"}, status=400)
    try:
        card_no = int(_body(request).get("card_number"))
    except (TypeError, ValueError):
        return JsonResponse({"error": "カード番号を選択してください。"}, status=400)
    catalog = _load_card_catalog()
    card = next((c for c in catalog["cards"] if c["card_number"] == card_no), None)
    if not card:
        return JsonResponse({"error": "カード番号がカードファイルにありません。"}, status=404)
    if BingoParticipantCard.objects.filter(card_number=card_no).exists():
        return JsonResponse({"error": "このカード番号はすでに別の人に割り当てられています。"}, status=409)
    BingoParticipantCard.objects.create(participant=person, card_number=card_no, numbers=card["numbers"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def participant_card_update(request, card_id):
    card = BingoParticipantCard.objects.filter(pk=card_id).first()
    if not card:
        return JsonResponse({"error": "カードが見つかりません。"}, status=404)
    show = _body(request).get("show_on_tv")
    if not isinstance(show, bool):
        return JsonResponse({"error": "テレビ表示の設定が正しくありません。"}, status=400)
    card.show_on_tv = show
    card.save(update_fields=["show_on_tv"])
    return JsonResponse({"ok": True})


@staff_member_required
@require_POST
def participant_card_delete(request, card_id):
    card = BingoParticipantCard.objects.filter(pk=card_id).first()
    if not card:
        return JsonResponse({"error": "カードが見つかりません。"}, status=404)
    card.delete()
    return JsonResponse({"ok": True})
