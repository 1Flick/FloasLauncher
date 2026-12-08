# Auxiliar de reabertura do Windows

O launcher copia este auxiliar e o aplicador original para a pasta privada de atualização. O auxiliar aguarda a saída do aplicador, verifica o SHA-256 e os metadados de versão do portátil instalado e abre o arquivo pelo caminho original. O fechamento manual usa apenas o aplicador.

Para reproduzir o binário, use o Mono C# 6.12.0.199 com as bibliotecas de execução 4.5 do Debian 13, pacote `6.12.0.199+dfsg-6`. Na raiz do projeto, execute

```sh
mcs -noconfig -nostdlib -r:/usr/lib/mono/4.5/mscorlib.dll -r:/usr/lib/mono/4.5/System.dll \
    -optimize+ -target:winexe -platform:x64 -deterministic \
    -out:app/lunar/launcher-update-reopen.exe tools/update-helper/Reopen.cs
sha256sum app/lunar/launcher-update-reopen.exe
```

Ao modificar o auxiliar, revise o novo hash fixado em `app/lunar/launcher-update.cjs`. O teste `tests/launcher-update-windows.test.cjs` compila dois portáteis de teste com os recursos de versão do Windows, aciona a troca com o aplicador distribuído e verifica qual versão reabriu.
