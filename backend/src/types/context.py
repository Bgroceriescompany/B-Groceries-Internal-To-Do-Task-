from functools import partial

from ..jobs.maintenance import telegram
from ..repositories.database import insert
from ..utils.serialization import encode
from ..validators.fields import identifier


class Context:
    def __init__(self, request, path, body, file):
        self.path, self.body, self.file = path, body, file
        self.method = "GET" if request.method == "HEAD" else request.method
        self.query = dict(request.query_params)
        self.params = request.path_params
        self.authorization = request.headers.get("authorization")
        self.refresh = request.cookies.get("refresh")
        self.primary_only = request.headers.get("x-read-consistency") == "primary"
        self.status, self.cookie, self.events = 200, None, []
        self.user = self.session = self.policy = None
        self.created_files = []

    @property
    def id(self):
        return identifier(self.params.get("id"))

    def disconnect(self, room):
        self.events.append(("disconnect", room))

    def alert(self, *args, **kwargs):
        self.events.append(("telegram", partial(telegram, *args, **kwargs)))

    def notify(self, uid, tid, message):
        n = insert(self.db, "Notification", userId=uid, taskId=tid, message=message)
        self.events.append(("notification", (str(uid), encode(n))))
