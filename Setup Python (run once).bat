@echo off
rem Downloads Python from python.org into the "python" folder here. Nothing is installed.
cd /d "%~dp0"
if exist "python\pythonw.exe" (echo Python is already here. & pause & exit /b 0)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol='Tls12'; try { Invoke-WebRequest -UseBasicParsing 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip' -OutFile 'python-embed.zip'; Expand-Archive 'python-embed.zip' 'python' -Force; Remove-Item 'python-embed.zip'; $s=Get-AuthenticodeSignature 'python\python.exe'; if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'Python Software Foundation'){ Remove-Item 'python' -Recurse -Force; throw 'The signature check failed, so the download was removed.' }; Write-Host 'Done. Now double-click Start Portable.bat' } catch { Write-Host ('Failed: ' + $_.Exception.Message); exit 1 }"
pause
