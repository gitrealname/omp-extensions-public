@echo off
rem Offer omp to Plannotator as the "Pi" agent provider.
rem Plannotator probes the binary named `pi` (and spawns `pi --mode rpc`).
rem omp speaks that RPC protocol, but its full model catalog overflows omp's
rem own 1 MiB RPC frame cap, so discovery fails. The catalog overlay below
rem keeps `get_available_models` small enough to be delivered.
setlocal
set "OMP_EXE=%~dp0omp.exe"
if not exist "%OMP_EXE%" set "OMP_EXE=omp.exe"
if "%OMP_PI_CATALOG%"=="" set "OMP_PI_CATALOG=%USERPROFILE%\.omp\agent\pi-catalog.yml"
if exist "%OMP_PI_CATALOG%" (
  "%OMP_EXE%" --config "%OMP_PI_CATALOG%" %*
) else (
  "%OMP_EXE%" %*
)
exit /b %ERRORLEVEL%
