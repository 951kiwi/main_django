from django.urls import path
from . import views

app_name = "nas"
urlpatterns = [
    path("", views.file_manager, name="manager"),
    path("upload/", views.upload_files, name="upload"),
    path("upload/chunk/", views.upload_chunk, name="upload_chunk"),
    path("folders/", views.subfolders, name="subfolders"),
    path("folders/create/", views.create_folder, name="create_folder"),
    path("rename/", views.rename, name="rename"),
    path("file/content/", views.file_content, name="file_content"),
    path("file/download/", views.download_file, name="download"),
    path("file/delete/", views.delete_file, name="delete"),
    path("file/edit/", views.office_editor, name="office_editor"),
    path("file/excel/", views.excel_editor, name="excel_editor"),
    path("file/excel/look/", views.excel_look, name="excel_look"),
    path("file/excel/save/", views.excel_save, name="excel_save"),
    path("file/onlyoffice-callback/", views.onlyoffice_callback, name="onlyoffice_callback"),
    path("upload_success/", views.file_manager, name="upload_success"),
]
