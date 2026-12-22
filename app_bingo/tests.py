from django.core.exceptions import ValidationError
from django.test import TestCase

from .models import BingoDraw, BingoGame, BingoCard
from .services import get_game, start_next_round, reroll_cards, reveal_card, state_payload


class BingoServiceTests(TestCase):
    def setUp(self):
        self.game = get_game()

    def test_four_cards_are_unique(self):
        start_next_round()
        cards = list(BingoCard.objects.filter(game=self.game).values_list("number", flat=True))
        self.assertEqual(len(cards), 4)
        self.assertEqual(len(set(cards)), 4)

    def test_reveal_adds_history_once(self):
        start_next_round()
        reveal_card(1)
        with self.assertRaises(ValidationError):
            reveal_card(1)
        self.assertEqual(BingoDraw.objects.filter(game=self.game).count(), 1)

    def test_special_mode_allows_exactly_five_rerolls(self):
        self.game.next_mode = "peek"
        self.game.save(update_fields=["next_mode"])
        start_next_round()
        for _ in range(5):
            reroll_cards()
        with self.assertRaises(ValidationError):
            reroll_cards()

    def test_third_mode_has_three_distinct_candidates_per_card(self):
        self.game.next_mode = "third"
        self.game.save(update_fields=["next_mode"])
        start_next_round()
        cards = list(BingoCard.objects.filter(game=self.game))
        self.assertEqual(len(cards), 4)
        self.assertTrue(all(len(card.candidates) == 3 for card in cards))
        all_candidates = [n for card in cards for n in card.candidates]
        self.assertEqual(len(set(all_candidates)), 12)
        self.assertTrue(all(card.number in card.candidates for card in cards))

    def test_tv_payload_does_not_include_hidden_card_numbers(self):
        start_next_round()
        self.game.refresh_from_db()
        payload = state_payload(self.game, include_secrets=False)
        self.assertTrue(all("number" not in card for card in payload["cards"]))


class TvRerollAfterDrawTests(TestCase):
    """抽選後はリロード 0 でも DEFAULT の次のカードセットへ進める。"""

    def setUp(self):
        self.game = get_game()

    def _start(self, mode):
        self.game.next_mode = mode
        self.game.save(update_fields=["next_mode"])
        start_next_round()
        BingoGame.objects.filter(pk=self.game.pk).update(reloads_remaining=0)

    def test_after_reveal_with_no_reloads_goes_to_default(self):
        self._start("peek")
        reveal_card(1)
        res = self.client.post("/bingo/api/tv/reroll/", "{}", content_type="application/json")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["advanced"])
        self.assertEqual(BingoGame.objects.get(pk=self.game.pk).active_mode, "default")

    def test_after_pinball_drop_without_client_flag_goes_to_default(self):
        self._start("pinball")
        number = state_payload(BingoGame.objects.get(pk=self.game.pk))["pinball_candidates"][0]
        drop = self.client.post("/bingo/api/tv/pinball/drop/", '{"number": %d}' % number, content_type="application/json")
        self.assertEqual(drop.status_code, 200)
        self.assertTrue(state_payload(BingoGame.objects.get(pk=self.game.pk))["drawn_this_set"])
        res = self.client.post("/bingo/api/tv/reroll/", "{}", content_type="application/json")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.json()["advanced"])
        self.assertEqual(BingoGame.objects.get(pk=self.game.pk).active_mode, "default")

    def test_before_draw_with_no_reloads_is_refused(self):
        self._start("peek")
        self.assertFalse(state_payload(BingoGame.objects.get(pk=self.game.pk))["drawn_this_set"])
        res = self.client.post("/bingo/api/tv/reroll/", "{}", content_type="application/json")
        self.assertEqual(res.status_code, 400)


class ManualNumberTests(TestCase):
    """管理画面で有効にした番号は "manual" として記録され、TVで演出できる。"""

    def setUp(self):
        from django.contrib.auth import get_user_model
        self.game = get_game()
        admin = get_user_model().objects.create_user("admin", password="x", is_staff=True)
        self.client.force_login(admin)

    def post(self, number, drawn):
        return self.client.post("/bingo/api/admin/number/state/", {"number": number, "drawn": drawn},
                                content_type="application/json")

    def test_manual_draw_is_marked_and_shown_in_tv_state(self):
        self.assertEqual(self.post(12, True).status_code, 200)
        self.assertEqual(BingoDraw.objects.get(game=self.game).mode, "manual")
        draws = self.client.get("/bingo/api/tv/state/").json()["draws"]
        self.assertEqual([(d["number"], d["mode"]) for d in draws], [(12, "manual")])

    def test_undo_removes_the_draw(self):
        self.post(12, True)
        self.post(12, False)
        self.assertFalse(BingoDraw.objects.filter(game=self.game).exists())
