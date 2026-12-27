"""Celery application. Worker + scheduler: `celery -A app worker -B`."""
import os

from celery import Celery

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "app.settings")

celery_app = Celery("app", include=["app.tasks"])
celery_app.config_from_object("django.conf:settings", namespace="CELERY")
