"""
URL configuration for main project.

The `urlpatterns` list routes URLs to views. For more information please see:
    https://docs.djangoproject.com/en/5.1/topics/http/urls/
Examples:
Function views
    1. Add an import:  from my_app import views
    2. Add a URL to urlpatterns:  path('', views.home, name='home')
Class-based views
    1. Add an import:  from other_app.views import Home
    2. Add a URL to urlpatterns:  path('', Home.as_view(), name='home')
Including another URLconf
    1. Import the include() function: from django.urls import include, path
    2. Add a URL to urlpatterns:  path('blog/', include('blog.urls'))
"""
from django.urls import path
from . import views


urlpatterns = [
    path("", views.home, name="home"),
    path("screensaver/",views.screensaver_settings,name="screensaver_settings"),
    # ⭐ 全デバイス一括取得は単体取得より「前」に置く
    path("api/devices/status/all/", views.get_all_devices_status_view, name="all_devices_status"),
    path("api/away/", views.away_mode, name="smarthome_away"),
    path("api/switchbot/devices/", views.switchbot_devices, name="smarthome_switchbot_devices"),
    path("devices/", views.device_list, name="smarthome_devices"),
    path("devices/add/", views.device_edit, name="smarthome_device_add"),
    path("devices/<int:pk>/", views.device_edit, name="smarthome_device_edit"),
    path("devices/<int:pk>/delete/", views.device_delete, name="smarthome_device_delete"),
    path("history/", views.history, name="smarthome_history"),
]
