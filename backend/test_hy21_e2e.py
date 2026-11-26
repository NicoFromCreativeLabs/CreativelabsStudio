"""End-to-end check of the hy21 backend over HTTP. Start the server first:
  MESH_BACKEND=hy21 .venv-hy21/Scripts/python.exe -m uvicorn app.main:app --port 8765
then: python test_hy21_e2e.py [image] [resolution]"""
import json
import sys
import time
import urllib.request
import uuid

BASE = "http://localhost:8765"
img = sys.argv[1] if len(sys.argv) > 1 else "vendor/Hunyuan3D-2.1/assets/example_images/004.png"
res = int(sys.argv[2]) if len(sys.argv) > 2 else 1024


def post_json(path, body):
    req = urllib.request.Request(BASE + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))


def upload(path):
    b = uuid.uuid4().hex
    data = open(path, "rb").read()
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x.png\"\r\nContent-Type: image/png\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
    req = urllib.request.Request(BASE + "/api/upload-image", body, {"Content-Type": f"multipart/form-data; boundary={b}"})
    return json.load(urllib.request.urlopen(req))


def wait(job_id):
    last = None
    t0 = time.time()
    while True:
        j = json.load(urllib.request.urlopen(f"{BASE}/api/jobs/{job_id}"))
        if (j["stage"], round(j["progress"], 2)) != last:
            last = (j["stage"], round(j["progress"], 2))
            print(f"  [{time.time()-t0:6.1f}s] {j['status']} {j['stage']} {j['progress']:.2f}", flush=True)
        if j["status"] in ("done", "failed"):
            return j
        time.sleep(1)


j = wait(upload(img)["job_id"])
assert j["status"] == "done", j
print("image ok", j["image_url"])
m = wait(post_json("/api/generate-mesh", {"image_job_id": j["job_id"], "resolution": res, "remesh": "none"})["job_id"])
assert m["status"] == "done", m
print("mesh ok", m["mesh_url"])
data = urllib.request.urlopen(BASE + m["mesh_url"]).read()
open("outputs/hy21_e2e.glb", "wb").write(data)
import trimesh
mesh = trimesh.load("outputs/hy21_e2e.glb", force="mesh")
print("faces", len(mesh.faces), "watertight", mesh.is_watertight, "extents", mesh.extents.round(2))
