' Inicia o Painel K1C (Fluidd local + camera) em segundo plano, sem abrir janela.
' Se ja estiver rodando, a segunda copia apenas encerra sozinha.
Set fso = CreateObject("Scripting.FileSystemObject")
painelDir = fso.GetParentFolderName(WScript.ScriptFullName) & "\painel"
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = painelDir
sh.Run "node """ & painelDir & "\server.js""", 0, False
