from django import forms
from django.forms import inlineformset_factory

from .models import Card, Command, Device

GRID_COLUMNS = 16
GRID_ROWS = 10  # 12行のうち下の2行は電力と外出モードが使う


class DeviceForm(forms.ModelForm):
    light_brightness = forms.IntegerField(label="明るさ (%)", min_value=1, max_value=100, required=False)
    light_mode = forms.ChoiceField(
        label="色の種類", choices=[("temp", "色温度（白〜電球色）"), ("color", "カラー")], required=False
    )
    light_temp = forms.IntegerField(label="色温度 (K)", min_value=2700, max_value=6500, required=False)
    light_color = forms.RegexField(
        label="カラー", regex=r"^#[0-9A-Fa-f]{6}$", required=False,
        widget=forms.TextInput(attrs={"type": "color"}),
    )

    class Meta:
        model = Device
        fields = ["name", "device_type", "device_id", "away_off"]
        labels = {"name": "名前", "device_type": "種類", "device_id": "デバイスID"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        default = self.instance.get_light_default()
        for key in ("brightness", "mode", "temp", "color"):
            self.fields[f"light_{key}"].initial = default[key]

    def save(self, commit=True):
        device = super().save(commit=False)
        if device.device_type == "light_detail":
            device.light_default = {
                key: self.cleaned_data.get(f"light_{key}") or Device.LIGHT_DEFAULT[key]
                for key in ("brightness", "mode", "temp", "color")
            }
        if commit:
            device.save()
        return device


class CardForm(forms.ModelForm):
    class Meta:
        model = Card
        fields = ["visible", "title", "sub_title", "x", "y", "width", "height"]
        labels = {
            "visible": "ホームに表示する",
            "title": "タイトル",
            "sub_title": "サブタイトル（部屋名など）",
            "x": "左から（列）",
            "y": "上から（行）",
            "width": "幅",
            "height": "高さ",
        }

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields["title"].required = False
        self.fields["sub_title"].required = False

    def clean(self):
        data = super().clean()
        if self.errors or not data.get("visible"):
            return data

        x, y, w, h = (data[k] for k in ("x", "y", "width", "height"))
        if x < 0 or y < 0 or w < 1 or h < 1 or x + w > GRID_COLUMNS or y + h > GRID_ROWS:
            raise forms.ValidationError(
                f"カードが画面からはみ出します（横{GRID_COLUMNS}列・縦{GRID_ROWS}行に収めてください）"
            )
        for other in Card.objects.filter(visible=True).exclude(pk=self.instance.pk):
            if (x < other.x + other.width and other.x < x + w
                    and y < other.y + other.height and other.y < y + h):
                raise forms.ValidationError(f"「{other.title}」のカードと重なっています")
        return data


CommandFormSet = inlineformset_factory(
    Device, Command,
    fields=["name", "command_type", "command", "parameter"],
    extra=1, can_delete=True,
    widgets={"name": forms.TextInput(attrs={"list": "command-names"})},
)
