$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    Add-Type -AssemblyName System.Speech
    Add-Type -AssemblyName System.Web.Extensions
    $references = @([System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location,
        [System.Web.Script.Serialization.JavaScriptSerializer].Assembly.Location)
    Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Globalization;
using System.Linq;
using System.Speech.Recognition;
using System.Threading;
using System.Web.Script.Serialization;

public static class DesktopVoice {
    private static readonly object OutputLock = new object();
    private const int AccessDenied = unchecked((int)0x80070005);
    private const int PrivacyStatementDeclined = unchecked((int)0x80045509);
    private const int NoCaptureDevices = unchecked((int)0xC00DABE0);
    private static void Emit(string type, string text) {
        lock (OutputLock) {
            Console.WriteLine(new JavaScriptSerializer().Serialize(new { type = type, text = text }));
            Console.Out.Flush();
        }
    }
    private static string ErrorCode(Exception error) {
        for (var current = error; current != null; current = current.InnerException) {
            if (current is UnauthorizedAccessException
                || current.HResult == AccessDenied
                || current.HResult == PrivacyStatementDeclined) {
                return "permission_denied";
            }
        }
        return "unavailable";
    }
    private static string AudioInputErrorCode(Exception error) {
        var common = ErrorCode(error);
        if (!String.Equals(common, "unavailable", StringComparison.Ordinal)) return common;
        for (var current = error; current != null; current = current.InnerException) {
            if (current is InvalidOperationException || current.HResult == NoCaptureDevices) {
                return "no_audio_device";
            }
        }
        return common;
    }
    public static void Run(string language) {
        SpeechRecognitionEngine recognizer = null;
        var finished = new ManualResetEventSlim(false);
        var recognitionCompleted = 0;
        var finishRequested = 0;
        try {
            var installed = SpeechRecognitionEngine.InstalledRecognizers();
            var match = installed.FirstOrDefault(r => String.Equals(r.Culture.Name, language, StringComparison.OrdinalIgnoreCase));
            if (match == null) {
                Emit("error", "no_recognizer");
                return;
            }
            recognizer = new SpeechRecognitionEngine(match);
            recognizer.LoadGrammar(new DictationGrammar());
            recognizer.SpeechHypothesized += (s, e) => Emit("interim", e.Result.Text);
            recognizer.SpeechRecognized += (s, e) => Emit("final", e.Result.Text);
            recognizer.RecognizeCompleted += (s, e) => {
                try {
                    if (e.Error != null) Emit("error", ErrorCode(e.Error));
                } finally {
                    Interlocked.Exchange(ref recognitionCompleted, 1);
                    finished.Set();
                }
            };
            try {
                recognizer.SetInputToDefaultAudioDevice();
            } catch (Exception error) {
                Emit("error", AudioInputErrorCode(error));
                return;
            }
            recognizer.RecognizeAsync(RecognizeMode.Multiple);
            Emit("ready", "");
            var parentMonitor = new Thread(() => {
                try {
                    string command;
                    while ((command = Console.ReadLine()) != null) {
                        if (String.Equals(command.Trim(), "finish", StringComparison.OrdinalIgnoreCase)
                            && Interlocked.Exchange(ref finishRequested, 1) == 0) {
                            recognizer.RecognizeAsyncStop();
                        }
                    }
                    if (Interlocked.Exchange(ref recognitionCompleted, 1) == 0) {
                        try {
                            recognizer.RecognizeAsyncCancel();
                        } catch {
                        }
                    }
                } catch (Exception error) {
                    Emit("error", ErrorCode(error));
                } finally {
                    finished.Set();
                }
            });
            parentMonitor.IsBackground = true;
            parentMonitor.Start();
            finished.Wait();
        } catch (Exception error) {
            Emit("error", ErrorCode(error));
        } finally {
            if (recognizer != null) {
                if (Volatile.Read(ref recognitionCompleted) == 0) {
                    try {
                        recognizer.RecognizeAsyncCancel();
                    } catch {
                    }
                }
                recognizer.Dispose();
            }
        }
    }
}
'@
    [DesktopVoice]::Run($env:DCC_MCP_VOICE_LANGUAGE)
} catch {
    [Console]::WriteLine('{"type":"error","text":"unavailable"}')
}
