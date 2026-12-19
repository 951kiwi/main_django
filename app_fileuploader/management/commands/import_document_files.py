from django.core.management.base import BaseCommand

from app_fileuploader import storage
from app_fileuploader.models import DocumentFile


class Command(BaseCommand):
    help = "以前の方式（DocumentFile）のファイルを FILEUPLOADER_ROOT にコピーします。元のファイルは残します。"

    def handle(self, *args, **options):
        copied = skipped = 0
        for item in DocumentFile.objects.select_related("uploaded_by").iterator():
            label = f"{item.uploaded_by.get_username()}: {item.relative_path}"
            try:
                relative_path = storage.clean_upload_path(item.relative_path)
                if storage.resolve(item.uploaded_by, relative_path).exists():
                    raise ValueError("同じ名前のファイルがすでにあります。")
                with item.file.open("rb") as handle:
                    storage.save_file(item.uploaded_by, relative_path, handle.chunks())
            except (ValueError, OSError) as exc:
                skipped += 1
                self.stderr.write(f"スキップ {label} ({exc})")
            else:
                copied += 1
                self.stdout.write(f"コピー {label}")
        self.stdout.write(f"完了: {copied} 件コピー、{skipped} 件スキップ")
