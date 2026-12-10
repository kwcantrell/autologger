"""Work around a memory-safety bug in NeMo's `run_nvrtc` (nemo/core/utils/cuda_python_utils.py).

NeMo compiles the small CUDA kernels behind its CUDA-graph decoders (greedy TDT/RNNT label
looping, MALSD beam search, CTC) with NVRTC and has NVRTC write the compile log and the PTX
into `b" " * size`, an immutable bytes object. The log of a clean compile is one byte (the
terminating NUL), and for size 1 CPython returns its shared one-byte singleton for 0x20 instead
of a new object (when the module was compiled from source rather than loaded from a .pyc, as on
the first run after a plain `uv sync`). NVRTC then overwrites that singleton with 0x00, and from
then on every one-byte bytes value 0x20 in the process reads as 0: `BytesIO(b"\\x20").read(1)[0]`
returns 0.

torch's weights-only unpickler (the default `torch.load` since 2.6) reads opcode arguments with
`read(1)[0]`, so after the first decode memo slot 32 decodes as slot 0, and loading TitaNet
fails with "Trying to call reduce for unrecognized function ('storage', …, '3', 'cpu', 81920)".
Loads before the first decode (Parakeet itself) still work, which is why only the speaker model
failed, and only in a process that had decoded with CUDA graphs.

`install()` replaces `run_nvrtc` (in NeMo's module and in every NeMo module that imported it by
name) with a version that hands NVRTC writable `bytearray` buffers. Call it after importing NeMo
and before the first decode.
"""

from __future__ import annotations

import sys


def run_nvrtc(kernel_string: str, kernel_name: bytes, program_name: bytes):
    """Same contract as NeMo's `run_nvrtc`: compile `kernel_string` and return the CUfunction
    `kernel_name`, but NVRTC only ever writes into buffers we own."""
    import numpy as np
    from cuda.bindings import driver as cuda
    from cuda.bindings import nvrtc
    from nemo.core.utils.cuda_python_utils import assert_drv

    err, prog = nvrtc.nvrtcCreateProgram(kernel_string.encode(), program_name, 0, [], [])
    assert_drv(err)
    try:
        # Errors raise NeMoCUDAPythonException as in NeMo, so its decoders fall back the same way.
        (err,) = nvrtc.nvrtcCompileProgram(prog, 0, [])
        assert_drv(err)
        err, size = nvrtc.nvrtcGetPTXSize(prog)
        assert_drv(err)
        ptx = bytearray(size)
        (err,) = nvrtc.nvrtcGetPTX(prog, ptx)
        assert_drv(err)
    finally:
        nvrtc.nvrtcDestroyProgram(prog)
    buf = np.frombuffer(ptx, dtype=np.uint8)
    err, module = cuda.cuModuleLoadData(buf.ctypes.data)
    assert_drv(err)
    err, kernel = cuda.cuModuleGetFunction(module, kernel_name)
    assert_drv(err)
    return kernel


def install() -> None:
    """Point NeMo's `run_nvrtc`, and every `nemo.*` module's imported copy of it, at ours.
    Idempotent; modules imported later get ours from cuda_python_utils."""
    try:
        from nemo.core.utils import cuda_python_utils as cpu_
    except ImportError:  # pragma: no cover - NeMo not installed
        return
    original = getattr(cpu_, "_stt_original_run_nvrtc", cpu_.run_nvrtc)
    cpu_._stt_original_run_nvrtc = original
    for name, mod in list(sys.modules.items()):
        if (name == "nemo" or name.startswith("nemo.")) and getattr(mod, "run_nvrtc", None) is original:
            mod.run_nvrtc = run_nvrtc
