from django.apps import AppConfig


class AppNasConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'app_NAS'
    # DBのテーブル名と適用済みマイグレーションを引き継ぐため、ラベルは以前の名前のままにする
    label = 'app_fileuploader'
