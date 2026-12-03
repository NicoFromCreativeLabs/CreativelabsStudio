# Created by CreativeLabsGTO for the CreativelabsStudio app (build script for the mesh_inpaint_processor extension). Not part of Tencent Hunyuan 3D 2.1; distributed alongside it, see NOTICE.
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
