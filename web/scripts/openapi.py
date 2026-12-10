"""Print the server's OpenAPI document (for `npm run gen:api`). Needs no issues folder."""

import json
from pathlib import Path

from iss.server.app import create_app

if __name__ == "__main__":
    app = create_app(Path("/nonexistent"), watch=False, check_at_start=False)
    print(json.dumps(app.openapi(), indent=1, sort_keys=True))
