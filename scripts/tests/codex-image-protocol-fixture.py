import base64
import json
import sys
from urllib.request import Request, urlopen


def send(body):
    print(json.dumps(body), flush=True)


for line in sys.stdin:
    r = json.loads(line)
    if "id" not in r:
        continue
    p = r["params"]
    if r["method"] == "initialize":
        ans = {}
    elif r["method"] == "thread/start":
        assert p["sandbox"] == "read-only"
        assert p["ephemeral"] is True
        config = next(a for a in sys.argv if a.startswith("mcp_servers="))
        url = json.loads(config.split("url=", 1)[1][:-2])
        data = json.dumps(
            {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
        ).encode()
        with urlopen(
            Request(url, data, {"Content-Type": "application/json"}), timeout=3
        ) as response:
            tools = json.load(response)["result"]["tools"]
            assert tools and all(t["annotations"]["readOnlyHint"] for t in tools)
        ans = {"thread": {"id": "thread"}}
    elif r["method"] == "turn/start":
        text = p["input"][-1]["text"].split("Latest user message:\n")[-1]
        images = [item for item in p["input"] if item["type"] != "text"]
        if text == "expect image":
            assert len(images) == 1
            assert set(images[0]) == {"type", "url"}
            assert images[0]["type"] == "image"
            uri = images[0]["url"]
            assert uri.startswith("data:image/png;base64,")
            assert base64.b64decode(uri.split(",", 1)[1], validate=True).startswith(
                b"\x89PNG\r\n\x1a\n"
            )
        else:
            assert text == "expect no image" and images == []
        send({"id": r["id"], "result": {"turn": {"id": "turn"}}})
        send(
            {
                "method": "item/agentMessage/delta",
                "params": {
                    "threadId": "thread",
                    "turnId": "turn",
                    "delta": "fixture verified",
                },
            }
        )
        send(
            {
                "method": "turn/completed",
                "params": {
                    "threadId": "thread",
                    "turn": {"id": "turn", "status": "completed"},
                },
            }
        )
        continue
    else:
        raise AssertionError(r["method"])
    send({"id": r["id"], "result": ans})
