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
