using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.Cryptography;

[assembly: AssemblyTitle("FloasSMP Launcher Update Reopen")]
[assembly: AssemblyCompany("FloasSMP")]
[assembly: AssemblyProduct("FloasSMP Launcher Update Reopen")]
[assembly: AssemblyVersion("1.0.0.0")]

internal static class Reopen
{
    private const string ApplyDigest = "01a3e97ba85d5229967134a115e04d6873d5d35f3cf040dc59cfa5692188ab92";
    private const long MaxPortableSize = 256L * 1024 * 1024;

    private static bool Same(string a, string b)
    {
        return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }

    private static void Require(bool value)
    {
        if (!value) throw new InvalidDataException();
    }

    private static void CheckPath(string path)
    {
        Require(path.Length > 3 && path[1] == ':' && path[2] == '\\' &&
                path.IndexOf(':', 2) == -1 && Same(Path.GetFullPath(path), path));
        for (string p = path; p != null; p = Path.GetDirectoryName(p))
            Require((File.GetAttributes(p) & FileAttributes.ReparsePoint) == 0);
    }

    private static FileStream LockAndVerify(string path, string digest)
    {
        CheckPath(path);
        var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            Require(file.Length > 0 && file.Length <= MaxPortableSize);
            using (var sha = SHA256.Create())
                Require(Same(BitConverter.ToString(sha.ComputeHash(file)).Replace("-", ""), digest));
            // Keep this handle open through Process.Start to exclude concurrent writes or replacement.
            return file;
        }
        catch
        {
            file.Dispose();
            throw;
        }
    }

    private static string Quote(string value)
    {
        // All arguments are regular Windows file paths, hashes, versions or decimal PIDs.
        Require(value.Length != 0 && value.IndexOf('"') == -1 &&
                value.IndexOf('\0') == -1 && !value.EndsWith("\\", StringComparison.Ordinal));
        return "\"" + value + "\"";
    }

    private static Process Start(string executable, string arguments)
    {
        var info = new ProcessStartInfo(executable, arguments) {
            UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(executable)
        };
        info.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        info.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_FILE");
        info.EnvironmentVariables.Remove("PORTABLE_EXECUTABLE_DIR");
        return Process.Start(info);
    }

    private static int Main(string[] args)
    {
        if (args.Length != 10) return 2;
        try
        {
            string apply = args[0], target = args[1], note = args[9];
            Require(Same(Path.GetExtension(target), ".exe") &&
                    Same(Path.GetDirectoryName(apply), Path.GetDirectoryName(note)) &&
                    Same(Path.GetDirectoryName(target), Path.GetDirectoryName(args[2])) &&
                    args[3].Length == 64 && args[4].Length == 64 && !Same(args[3], args[4]));
            int exit;
            var applyArgs = new string[9];
            Array.Copy(args, 1, applyArgs, 0, applyArgs.Length);
            // The existing helper waits for both launcher processes and performs the checked swap.
            using (var file = LockAndVerify(apply, ApplyDigest))
            using (var child = Start(apply, string.Join(" ", Array.ConvertAll(applyArgs, Quote))))
            {
                if (!child.WaitForExit(5 * 60 * 1000)) return 3;
                exit = child.ExitCode;
            }
            if (exit != 0 && exit != 1) return 3;
            // Use the exit of the verified helper from this attempt, never a possibly stale receipt.
            bool updated = exit == 0;
            using (var file = LockAndVerify(target, updated ? args[4] : args[3]))
            {
                var version = FileVersionInfo.GetVersionInfo(target);
                Require(version.ProductName == "FloasSMP Launcher" && version.CompanyName == "FloasSMP" &&
                        version.ProductVersion == (updated ? args[6] : args[5]));
                using (var launcher = Start(target, "")) { }
            }
            return exit;
        }
        catch
        {
            // A failed verification or an unusual filesystem must never launch another executable.
            return 2;
        }
    }
}
