import random
from django.db import transaction
from django.core.exceptions import ValidationError
from .models import BingoGame, BingoNumber, BingoCard, BingoDraw

SPECIAL_MODES = {"pinball", "half", "peek", "third"}
PINBALL_RANGES = {
    "1-15": (1, 15), "16-30": (16, 30), "31-45": (31, 45),
    "46-60": (46, 60), "61-75": (61, 75),
}
HALF_RANGES = {"1-35": (1, 35), "36-75": (36, 75)}


def get_game():
    game, _ = BingoGame.objects.get_or_create(pk=1)
    existing = set(BingoNumber.objects.values_list("number", flat=True))
    missing = [BingoNumber(number=n) for n in range(1, 76) if n not in existing]
    if missing:
        BingoNumber.objects.bulk_create(missing)
    return game


def _eligible_numbers(game, low=1, high=75):
    drawn = BingoDraw.objects.filter(game=game).values_list("number__number", flat=True)
    return list(BingoNumber.objects.filter(
        enabled=True, number__gte=low, number__lte=high
    ).exclude(number__in=drawn).values_list("number", flat=True))


def _make_cards(game, mode):
    BingoCard.objects.filter(game=game).delete()
    low, high = 1, 75
    if mode == "pinball":
        low, high = PINBALL_RANGES.get(game.pinball_range, (1, 15))
    elif mode == "half":
        low, high = HALF_RANGES.get(game.half_range, (1, 35))

    eligible = _eligible_numbers(game, low, high)
    if mode == "third":
        if len(eligible) < 3:
            raise ValidationError("3分の1ゲームには未抽選の候補番号が3個以上必要です。")
        for slot in range(4):
            # 1枚のカード内の候補3つは重複させず、カード間の数字重複は許可する
            options = random.sample(eligible, 3)
            chosen = random.choice(options)
            BingoCard.objects.create(game=game, slot=slot + 1, number=chosen, candidates=options)
        return

    if not eligible:
        raise ValidationError("選択範囲に未抽選の有効番号がありません。")
    # 抽選済み番号は除外。カード間の重複は許可するため、残り1個でも4枚に割り当て可能
    for slot, number in enumerate(random.choices(eligible, k=4), start=1):
        BingoCard.objects.create(game=game, slot=slot, number=number)


@transaction.atomic
def start_next_round():
    game = get_game()
    game = BingoGame.objects.select_for_update().get(pk=game.pk)
    mode = game.next_mode
    game.active_mode = mode
    game.reloads_remaining = 0 if mode == "default" else 5
    game.round_number = game.round_number + 1 if game.is_started else 1
    game.is_started = True
    game.save()
    _make_cards(game, mode)
    return game


@transaction.atomic
def reroll_cards(consume_reload=True, force_default=False):
    game = BingoGame.objects.select_for_update().get(pk=1)
    if force_default:
        game.active_mode = "default"
        game.reloads_remaining = 0
        game.save(update_fields=["active_mode", "reloads_remaining", "updated_at"])
    if consume_reload and game.active_mode != "default":
        if game.reloads_remaining <= 0:
            raise ValidationError("このモードのリロード回数を使い切りました。")
        game.reloads_remaining -= 1
        game.save(update_fields=["reloads_remaining", "updated_at"])
    _make_cards(game, game.active_mode)
    return game


def drawn_this_set(game):
    """今のカードセットを配ったあとに 1 つでも抽選したか（カードを開いた／ピンボールで落とした）。"""
    cards = BingoCard.objects.filter(game=game)
    if cards.filter(is_revealed=True).exists():
        return True
    dealt = cards.order_by("created_at").values_list("created_at", flat=True).first()
    return dealt is not None and BingoDraw.objects.filter(game=game, created_at__gte=dealt).exists()


@transaction.atomic
def reveal_card(slot):
    game = BingoGame.objects.select_for_update().get(pk=1)
    card = BingoCard.objects.select_for_update().get(game=game, slot=slot)
    if card.is_revealed:
        raise ValidationError("このカードはすでに開かれています。")
    if BingoCard.objects.filter(game=game, is_revealed=True).exists():
        raise ValidationError("同時に開けられるカードは1枚だけです。テンキー5で次のカードを準備してください。")
    number_obj = BingoNumber.objects.get(number=card.number)
    if BingoDraw.objects.filter(game=game, number=number_obj).exists():
        raise ValidationError("この番号はすでに抽選済みです。")
    BingoDraw.objects.create(game=game, number=number_obj, card_slot=slot, mode=game.active_mode)
    card.is_revealed = True
    card.save(update_fields=["is_revealed"])
    return game, card


@transaction.atomic
def reset_game():
    game = get_game()
    game = BingoGame.objects.select_for_update().get(pk=game.pk)
    BingoDraw.objects.filter(game=game).delete()
    BingoCard.objects.filter(game=game).delete()
    game.active_mode = "default"
    game.next_mode = "default"
    game.reloads_remaining = 0
    game.round_number = 0
    game.is_started = False
    game.save()
    return game


def state_payload(game, include_secrets=False):
    draws = list(game.draws.select_related("number").all())
    cards = []
    for card in game.cards.all():
        item = {"slot": card.slot, "revealed": card.is_revealed}
        if card.is_revealed:
            item["number"] = card.number
        if include_secrets:
            item["number"] = card.number
            item["candidates"] = card.candidates
        elif game.active_mode == "third" and not card.is_revealed:
            item["candidates"] = card.candidates
        elif game.active_mode == "peek" and not card.is_revealed:
            digit_segments = {
                "0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc",
                "5": "afgcd", "6": "afgecd", "7": "abc", "8": "abcdefg", "9": "abfgcd",
            }
            item["peek"] = [
                "".join(seg for seg in "abfg" if seg in digit_segments[digit])
                for digit in str(card.number)
            ]
            clue = item["peek"]
            available = _eligible_numbers(game)
            item["candidates"] = [n for n in available if [
                "".join(seg for seg in "abfg" if seg in digit_segments[digit])
                for digit in str(n)
            ] == clue]
        cards.append(item)
    numbers = list(BingoNumber.objects.order_by("number").values("number", "enabled"))
    pinball_low, pinball_high = PINBALL_RANGES.get(game.pinball_range, (1, 15))
    pinball_candidates = _eligible_numbers(game, pinball_low, pinball_high)
    return {
        "mode": game.active_mode,
        "next_mode": game.next_mode if include_secrets else None,
        "pinball_range": game.pinball_range,
        "half_range": game.half_range,
        "pinball_candidates": pinball_candidates,
        "reloads_remaining": game.reloads_remaining,
        "drawn_this_set": drawn_this_set(game),
        "round_number": game.round_number,
        "is_started": game.is_started,
        "cards": cards,
        "draws": [{"number": d.number.number, "slot": d.card_slot, "mode": d.mode,
                   "created_at": d.created_at.isoformat()} for d in draws],
        "numbers": numbers if include_secrets else [
            {"number": n["number"], "enabled": n["enabled"],
             "drawn": any(d.number.number == n["number"] for d in draws)}
            for n in numbers
        ],
        "drawn_numbers": [d.number.number for d in draws],
    }
