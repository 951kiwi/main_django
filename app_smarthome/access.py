from functools import wraps

from django.contrib.auth.views import redirect_to_login
from django.http import JsonResponse
from django.shortcuts import render
from django.utils import timezone

SESSION_AGE = 90 * 24 * 60 * 60


def staff_only(view):
    """
    スタッフ権限のあるユーザーだけに許可する。
    /register/ で誰でもアカウントを作れるため、ログインだけでは家電を守れない。
    """

    @wraps(view)
    def wrapper(request, *args, **kwargs):
        user = request.user
        is_api = "/api/" in request.path or request.method == "POST"

        if not (user.is_authenticated and user.is_staff):
            if is_api:
                status = 403 if user.is_authenticated else 401
                return JsonResponse(
                    {"status": "error", "message": "ログインが必要です"}, status=status
                )
            if not user.is_authenticated:
                return redirect_to_login(request.get_full_path())
            return render(request, "smarthome/forbidden.html", status=403)

        # 壁掛けタブレットが2週間ごとにログアウトされないよう、使っている間は延長する
        today = timezone.localdate().isoformat()
        if request.session.get("smarthome_extended") != today:
            request.session["smarthome_extended"] = today
            request.session.set_expiry(SESSION_AGE)

        return view(request, *args, **kwargs)

    return wrapper
