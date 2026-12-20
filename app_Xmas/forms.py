from django import forms

from .models import Question


class QuestionForm(forms.ModelForm):
    class Meta:
        model = Question
        fields = [
            "text", "choice_a", "choice_b", "choice_c", "choice_d", "correct",
            "time_limit", "points_1st", "points_2nd", "points_3rd", "points_other",
            "video", "video_seconds", "answer_video",
        ]
        labels = {
            "text": "問題文", "choice_a": "A", "choice_b": "B",
            "choice_c": "C", "choice_d": "D", "correct": "正解",
        }
        widgets = {
            "text": forms.Textarea(attrs={"rows": 3}),
            "video": forms.ClearableFileInput(attrs={"accept": "video/*"}),
            "answer_video": forms.ClearableFileInput(attrs={"accept": "video/*"}),
        }
