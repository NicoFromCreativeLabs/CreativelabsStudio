"""End-to-end: image -> shape -> texture over HTTP (backend on :8791 with MESH_BACKEND=hy21).
python test_hy21_texture_e2e.py <image.png>"""
import json, sys, time, urllib.request, uuid

BASE = "http://127.0.0.1:8791"
img = sys.argv[1]


def post_json(path, body):
    req = urllib.request.Request(BASE + path, json.dumps(body).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req))


def save_image(path):
    b = uuid.uuid4().hex
    data = open(path, "rb").read()
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x.png\"\r\nContent-Type: image/png\r\n\r\n").encode() + data + f"\r\n--{b}--\r\n".encode()
    req = urllib.request.Request(BASE + "/api/save-image", body, {"Content-Type": f"multipart/form-data; boundary={b}"})
    return json.load(urllib.request.urlopen(req))


def wait(job_id, label):
    last, t0 = None, time.time()
    while True:
        j = json.load(urllib.request.urlopen(f"{BASE}/api/jobs/{job_id}"))
        key = (j["stage"], round(j["progress"], 2))
        if key != last:
            last = key
            print(f"  [{label} {time.time()-t0:6.0f}s] {j['status']} {j['stage']} {j['progress']:.2f}", flush=True)
        if j["status"] in ("done", "failed"):
            return j
        time.sleep(2)


image = wait(save_image(img)["job_id"], "image")
assert image["status"] == "done", image
mesh = wait(post_json("/api/generate-mesh", {"image_job_id": image["job_id"], "resolution": 1024, "remesh": "none"})["job_id"], "shape")
assert mesh["status"] == "done", mesh
open("outputs/e2e_shape.glb", "wb").write(urllib.request.urlopen(BASE + mesh["mesh_url"]).read())
tex = wait(post_json("/api/texture-mesh", {"mesh_job_id": mesh["job_id"]})["job_id"], "texture")
assert tex["status"] == "done", tex
data = urllib.request.urlopen(BASE + tex["mesh_url"]).read()
open("outputs/e2e_textured.glb", "wb").write(data)
import trimesh
m = trimesh.load("outputs/e2e_textured.glb", force="mesh")
print("textured glb:", len(data) // 1024, "KB, faces", len(m.faces), "extents", m.extents.round(2), "material", type(m.visual.material).__name__)
