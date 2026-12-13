from django.urls import path
from . import views

app_name = "app_bingo"

urlpatterns = [
    path("", views.tv_page, name="tv"),
    path("screensaver/", views.spotify_screensaver, name="spotify_screensaver"),
    path("screensaver/connect/", views.spotify_connect, name="spotify_connect"),
    path("screensaver/callback/", views.spotify_callback, name="spotify_callback"),
    path("screensaver/api/now-playing/", views.spotify_now_playing, name="spotify_now_playing"),
    path("admin/", views.admin_page, name="admin"),
    path("api/admin/state/", views.admin_state, name="admin_state"),
    path("api/tv/state/", views.tv_state, name="tv_state"),
    path("api/admin/mode/", views.set_next_mode, name="set_next_mode"),
    path("api/admin/ranges/", views.set_ranges, name="set_ranges"),
    path("api/admin/number/add/", views.add_number, name="add_number"),
    path("api/admin/number/toggle/", views.toggle_number, name="toggle_number"),
    path("api/admin/round/start/", views.start_round, name="start_round"),
    path("api/admin/reroll/", views.reroll, name="reroll"),
    path("api/tv/reroll/", views.tv_reroll, name="tv_reroll"),
    path("api/admin/reset/", views.reset, name="reset"),
    path("api/admin/number/state/", views.set_number_state, name="set_number_state"),
    path("api/tv/reveal/<int:slot>/", views.tv_reveal, name="tv_reveal"),
    path("api/tv/pinball/drop/", views.tv_pinball_drop, name="tv_pinball_drop"),
    path("api/admin/participants/add/", views.participant_add, name="participant_add"),
    path("api/admin/participants/<int:participant_id>/delete/", views.participant_delete, name="participant_delete"),
    path("api/admin/participants/<int:participant_id>/cards/add/", views.participant_card_add, name="participant_card_add"),
    path("api/admin/participant-cards/<int:card_id>/update/", views.participant_card_update, name="participant_card_update"),
    path("api/admin/participant-cards/<int:card_id>/delete/", views.participant_card_delete, name="participant_card_delete"),

]
