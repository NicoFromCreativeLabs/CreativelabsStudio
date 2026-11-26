"""Queue / cancel / fast-track logic with a fake slow pipeline (no GPU). Run: python test_job_cancel.py"""
import time

from PIL import Image

import app.jobs as jobs


class SlowPipeline:
    def generate_image(self, prompt, negative, seed, on_progress):
        for i in range(30):  # ~3 s, checkpoints every 0.1 s like denoising steps
            time.sleep(0.1)
            on_progress(f"step {i}", i / 30)
        return Image.new("RGB", (8, 8), "red")


jobs.get_pipeline = lambda: SlowPipeline()
m = jobs.JobManager()
a = m.create_image("first", None, 1)
time.sleep(0.4)
b = m.create_image("second", None, 2)
time.sleep(0.2)
ahead, blocker = m.queue_info(b)
print("B queue:", ahead, "|", blocker)
assert ahead == 1 and blocker.startswith("image job"), (ahead, blocker)

t0 = time.time()
n = m.fasttrack(b)
print("fasttrack cancelled", n, "job(s); A status now:", a.status.value, a.stage)
assert n == 1
while a.status not in (jobs.JobStatus.CANCELLED, jobs.JobStatus.DONE):
    time.sleep(0.05)
print(f"A ended as {a.status.value} after {time.time() - t0:.2f}s (a full run takes ~3s)")
assert a.status == jobs.JobStatus.CANCELLED and time.time() - t0 < 1.0
while b.status not in (jobs.JobStatus.DONE, jobs.JobStatus.FAILED):
    time.sleep(0.1)
print("B ended as", b.status.value, "after", f"{time.time() - t0:.2f}s")
assert b.status == jobs.JobStatus.DONE

# cancelling a queued job removes it without running it
c = m.create_image("third", None, 3)
d = m.create_image("fourth", None, 4)
m.cancel(d)
assert d.status == jobs.JobStatus.CANCELLED
while c.status != jobs.JobStatus.DONE:
    time.sleep(0.1)
time.sleep(0.2)
assert d.status == jobs.JobStatus.CANCELLED and d.image_path is None
print("PASS")
