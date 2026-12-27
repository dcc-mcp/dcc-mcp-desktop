// Compiled by Windows PowerShell 5.1. A preview owns only its child job,
// never the invoking shell, another desktop, or a process found by PID.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace DccBuddy.Preview
{
    public sealed class OwnedJob : IDisposable
    {
        private const int JobObjectBasicAccountingInformation = 1;
        private const int JobObjectExtendedLimitInformation = 9;
        private const uint KillOnJobClose = 0x2000;
        private const uint Suspended = 4;
        private const uint ExtendedStartupInfoPresent = 0x80000;
        private const uint NoWindow = 0x08000000;
        private const uint UseStdHandles = 0x100;
        private const int JobList = 0x2000D;
        private const int HandleList = 0x20002;

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits
        {
            public long ProcessTime, JobTime;
            public uint Flags;
            public UIntPtr MinimumWorkingSet, MaximumWorkingSet;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
            public ulong Reads, Writes, Others, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Accounting
        {
            public long User, Kernel, PeriodUser, PeriodKernel;
            public uint Faults, Total, Active, Terminated;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct StartupInfoEx
        {
            public int Size;
            public IntPtr Reserved, Desktop, Title;
            public uint X, Y, Width, Height, Columns, Rows, Fill, Flags;
            public ushort Show, ReservedSize;
            public IntPtr ReservedBytes, Input, Output, Error, Attributes;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo
        {
            public IntPtr Process, Thread;
            public int ProcessId, ThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern SafeFileHandle CreateJobObjectW(IntPtr attributes, IntPtr name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            SafeFileHandle job, int type, ref ExtendedLimits limits, int size);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool QueryInformationJobObject(
            SafeFileHandle job, int type, out Accounting data, int size, IntPtr returned);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool InitializeProcThreadAttributeList(
            IntPtr list, int count, int flags, ref IntPtr size);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateProcThreadAttribute(
            IntPtr list, int flags, IntPtr key, IntPtr value, IntPtr size, IntPtr previous, IntPtr returned);

        [DllImport("kernel32.dll")]
        private static extern void DeleteProcThreadAttributeList(IntPtr list);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcessW(
            string file, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
            bool inheritHandles, uint flags, IntPtr environment, string directory,
            ref StartupInfoEx startup, out ProcessInfo process);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint ResumeThread(IntPtr thread);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        private readonly SafeFileHandle job;

        public OwnedJob()
        {
            job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
            var limits = new ExtendedLimits { Flags = KillOnJobClose };
            if (job.IsInvalid || !SetInformationJobObject(job, JobObjectExtendedLimitInformation,
                ref limits, Marshal.SizeOf(limits)))
            {
                var error = new Win32Exception();
                job.Dispose();
                throw error;
            }
        }

        public void Dispose() { job.Dispose(); }

        public bool IsEmpty()
        {
            Accounting data;
            if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation,
                out data, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
                throw new Win32Exception();
            return data.Active == 0;
        }

        private static void SetAttribute(IntPtr list, int key, IntPtr values, int count)
        {
            if (!UpdateProcThreadAttribute(list, 0, new IntPtr(key), values,
                new IntPtr(count * IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                throw new Win32Exception();
        }

        // Only fixed launcher arguments are passed here. User-selected paths
        // travel as working directories or environment values, never shell code.
        public Process Start(string file, string arguments, string directory, string logDirectory)
        {
            bool redirect = !String.IsNullOrEmpty(logDirectory);
            using (var output = redirect ? OpenLog(logDirectory, "cuemesh.stdout.log") : null)
            using (var error = redirect ? OpenLog(logDirectory, "cuemesh.stderr.log") : null)
            {
                var startup = new StartupInfoEx { Size = Marshal.SizeOf(typeof(StartupInfoEx)) };
                int count = redirect ? 2 : 1;
                IntPtr size = IntPtr.Zero;
                InitializeProcThreadAttributeList(IntPtr.Zero, count, 0, ref size);
                if (size == IntPtr.Zero) throw new Win32Exception();
                IntPtr list = Marshal.AllocHGlobal(size);
                IntPtr handles = IntPtr.Zero;
                try
                {
                    if (!InitializeProcThreadAttributeList(list, count, 0, ref size))
                        throw new Win32Exception();
                    startup.Attributes = list;
                    handles = Marshal.AllocHGlobal(3 * IntPtr.Size);
                    Marshal.WriteIntPtr(handles, job.DangerousGetHandle());
                    // Job membership is atomic with creation. Attaching after
                    // Start can miss both a fast child and an abrupt launcher exit.
                    SetAttribute(list, JobList, handles, 1);
                    if (redirect)
                    {
                        startup.Flags = UseStdHandles;
                        startup.Output = output.SafeFileHandle.DangerousGetHandle();
                        startup.Error = error.SafeFileHandle.DangerousGetHandle();
                        Marshal.WriteIntPtr(handles, IntPtr.Size, startup.Output);
                        Marshal.WriteIntPtr(handles, 2 * IntPtr.Size, startup.Error);
                        SetAttribute(list, HandleList, IntPtr.Add(handles, IntPtr.Size), 2);
                    }
                    return Spawn(file, arguments, directory, redirect, ref startup);
                }
                finally
                {
                    if (startup.Attributes != IntPtr.Zero) DeleteProcThreadAttributeList(list);
                    Marshal.FreeHGlobal(handles);
                    Marshal.FreeHGlobal(list);
                    GC.KeepAlive(job);
                }
            }
        }

        private static FileStream OpenLog(string directory, string name)
        {
            return new FileStream(Path.Combine(directory, name), FileMode.Create,
                FileAccess.Write, FileShare.Read | FileShare.Inheritable);
        }

        private static Process Spawn(string file, string arguments, string directory,
            bool redirect, ref StartupInfoEx startup)
        {
            var command = new StringBuilder("\"" + file + "\" " + arguments);
            ProcessInfo info;
            if (!CreateProcessW(file, command, IntPtr.Zero, IntPtr.Zero, redirect,
                ExtendedStartupInfoPresent | NoWindow | Suspended, IntPtr.Zero,
                directory, ref startup, out info))
                throw new Win32Exception();
            try
            {
                // Pin the exact process before even a short-lived profile gate
                // can exit. A failed resume is cleaned up by the owning job.
                var process = Process.GetProcessById(info.ProcessId);
                try
                {
                    if (process.Handle == IntPtr.Zero || ResumeThread(info.Thread) == UInt32.MaxValue)
                        throw new Win32Exception();
                    return process;
                }
                catch
                {
                    process.Dispose();
                    throw;
                }
            }
            finally
            {
                CloseHandle(info.Thread);
                CloseHandle(info.Process);
            }
        }
    }
}
