@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64
set "CUDA_HOME=C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v11.8"
set "PATH=%CUDA_HOME%\bin;%PATH%"
set "DISTUTILS_USE_SDK=1"
set "PYBIN=%~dp0.venv\Scripts\python.exe"

echo === Building custom_rasterizer ===
cd /d "%~dp0vendor\Hunyuan3D-2\hy3dgen\texgen\custom_rasterizer"
"%PYBIN%" -m pip install --no-build-isolation .
if errorlevel 1 exit /b 1

echo === Building differentiable_renderer (mesh_processor) ===
cd /d "%~dp0vendor\Hunyuan3D-2\hy3dgen\texgen\differentiable_renderer"
"%PYBIN%" setup.py build_ext --inplace
