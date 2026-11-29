from django.contrib import admin
from .models import BingoNumber, BingoGame, BingoCard, BingoDraw


@admin.register(BingoNumber)
class BingoNumberAdmin(admin.ModelAdmin):
    list_display = ("number", "enabled", "created_at")
    list_filter = ("enabled",)
    search_fields = ("number",)
    ordering = ("number",)


class BingoCardInline(admin.TabularInline):
    model = BingoCard
    extra = 0
    readonly_fields = ("slot", "number", "candidates", "is_revealed")


@admin.register(BingoGame)
class BingoGameAdmin(admin.ModelAdmin):
    list_display = ("id", "active_mode", "next_mode", "round_number", "reloads_remaining", "is_started")
    inlines = (BingoCardInline,)


@admin.register(BingoDraw)
class BingoDrawAdmin(admin.ModelAdmin):
    list_display = ("game", "number", "card_slot", "mode", "created_at")
    list_filter = ("mode",)
    readonly_fields = ("game", "number", "card_slot", "mode", "created_at")
