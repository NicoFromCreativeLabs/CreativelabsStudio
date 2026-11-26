@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvarsall.bat" x64
set "CUDA_HOME=C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA\v11.8"
set "PATH=%CUDA_HOME%\bin;%PATH%"
set "DISTUTILS_USE_SDK=1"
set "PYBIN=%~dp0.venv-hy21\Scripts\python.exe"

echo === Building custom_rasterizer ===
cd /d "%~dp0vendor\Hunyuan3D-2.1\hy3dpaint\custom_rasterizer"
"%PYBIN%" -m pip install --no-build-isolation .
if errorlevel 1 exit /b 1

echo === Building mesh_inpaint_processor ===
cd /d "%~dp0vendor\Hunyuan3D-2.1\hy3dpaint\DifferentiableRenderer"
"%PYBIN%" setup_mesh_inpaint.py build_ext --inplace
if errorlevel 1 exit /b 1
