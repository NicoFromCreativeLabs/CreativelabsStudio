from pybind11.setup_helpers import Pybind11Extension, build_ext
from setuptools import setup

setup(
    name="mesh_inpaint_processor",
    ext_modules=[
        Pybind11Extension(
            "mesh_inpaint_processor",
            ["mesh_inpaint_processor.cpp"],
            cxx_std=17,
        )
    ],
    cmdclass={"build_ext": build_ext},
)
