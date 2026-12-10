"""Regression for nemo_nvrtc.py: compiling NeMo's CUDA-graph decoder kernels must not corrupt
CPython's one-byte bytes singleton for 0x20 (which broke every later weights-only torch.load in
the process, e.g. TitaNet after the first ASR job). The bug only shows when NeMo is compiled
from source, so the check runs in a subprocess with an empty bytecode cache."""

from __future__ import annotations

import os
import subprocess
import sys

import pytest

pytestmark = pytest.mark.gpu

torch = pytest.importorskip("torch")
if not torch.cuda.is_available():  # pragma: no cover
    pytest.skip("no CUDA device", allow_module_level=True)

CHECK = r"""
import io, torch
torch.zeros(1, device="cuda")
import nemo.collections.asr  # noqa: F401
from nemo.collections.asr.parts.submodules.transducer_decoding import tdt_label_looping
from stt.backends import nemo_nvrtc
nemo_nvrtc.install()
assert tdt_label_looping.run_nvrtc is nemo_nvrtc.run_nvrtc
tdt_label_looping.run_nvrtc('extern "C" __global__ void k(int *x) { }', b"k", b"k.cu")
print(io.BytesIO(b"\x20").read(1)[0])
"""


def test_kernel_compile_keeps_bytes_singletons(tmp_path):
    env = dict(os.environ, PYTHONPYCACHEPREFIX=str(tmp_path))  # compile NeMo from source
    out = subprocess.run([sys.executable, "-c", CHECK], env=env, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr[-2000:]
    assert out.stdout.strip().splitlines()[-1] == "32"
