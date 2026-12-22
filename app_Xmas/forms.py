from django import forms

from .models import Question


class QuestionForm(forms.ModelForm):
    class Meta:
        model = Question
        fields = [
            "text", "answer_type", "answer_text", "choice_a", "choice_b", "choice_c", "choice_d", "correct",
            "explanation", "time_limit", "points", "speed_points",
            "video", "video_while_answering", "video_seconds", "answer_video",
            "choice_a_image", "choice_b_image", "choice_c_image", "choice_d_image",
        ]
        labels = {
            "text": "問題文", "choice_a": "A", "choice_b": "B",
            "choice_c": "C", "choice_d": "D", "correct": "正解",
        }
        widgets = {
            "text": forms.Textarea(attrs={"rows": 3}),
            "explanation": forms.Textarea(attrs={"rows": 3}),
            "video": forms.ClearableFileInput(attrs={"accept": "video/*"}),
            "answer_video": forms.ClearableFileInput(attrs={"accept": "video/*"}),
            **{
                f"choice_{c}_image": forms.ClearableFileInput(attrs={"accept": "image/*"})
                for c in "abcd"
            },
        }
