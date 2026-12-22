param(
    [Parameter(Position = 0)][string]$Mode,
    [Parameter(Position = 1)][string]$KeyName,
    [Parameter(Position = 2)][string]$Ciphertext
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PlaneHello
{
    const string ProviderName = "Microsoft Platform Crypto Provider";
    const uint NCRYPT_PAD_OAEP_FLAG = 0x00000004;
    const uint NCRYPT_UI_PROTECT_KEY_FLAG = 0x00000001;
    const uint NCRYPT_UI_FORCE_HIGH_PROTECTION_FLAG = 0x00000002;
    const uint NCRYPT_ALLOW_DECRYPT_FLAG = 0x00000001;

    [StructLayout(LayoutKind.Sequential)]
    struct UiPolicy
    {
        public uint dwVersion;
        public uint dwFlags;
        public IntPtr pszCreationTitle;
        public IntPtr pszFriendlyName;
        public IntPtr pszDescription;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct OaepPadding
    {
        public IntPtr pszAlgId;
        public IntPtr pbLabel;
        public uint cbLabel;
    }

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptOpenStorageProvider(out IntPtr phProvider, string pszProviderName, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptCreatePersistedKey(IntPtr hProvider, out IntPtr phKey, string pszAlgId,
        string pszKeyName, uint dwLegacyKeySpec, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptSetProperty(IntPtr hObject, string pszProperty, IntPtr pbInput, uint cbInput, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptFinalizeKey(IntPtr hKey, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptOpenKey(IntPtr hProvider, out IntPtr phKey, string pszKeyName,
        uint dwLegacyKeySpec, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptEncrypt(IntPtr hKey, byte[] pbInput, uint cbInput, ref OaepPadding pPaddingInfo,
        byte[] pbOutput, uint cbOutput, out uint pcbResult, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptDecrypt(IntPtr hKey, byte[] pbInput, uint cbInput, ref OaepPadding pPaddingInfo,
        byte[] pbOutput, uint cbOutput, out uint pcbResult, uint dwFlags);

    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
    static extern int NCryptDeleteKey(IntPtr hKey, uint dwFlags);

    [DllImport("ncrypt.dll")]
    static extern int NCryptFreeObject(IntPtr hObject);

    static string Error(string code)
    {
        return "{\"ok\":false,\"code\":\"" + code + "\"}";
    }

    static bool IsValidKeyName(string keyName)
    {
        if (string.IsNullOrEmpty(keyName) || keyName.Length > 100) return false;
        return keyName.StartsWith("Plane Vault ", StringComparison.Ordinal);
    }

    static int SetDword(IntPtr hKey, string name, uint value)
    {
        IntPtr buffer = Marshal.AllocHGlobal(4);
        try
        {
            Marshal.WriteInt32(buffer, unchecked((int)value));
            return NCryptSetProperty(hKey, name, buffer, 4, 0);
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    static int SetUiPolicy(IntPtr hKey)
    {
        IntPtr title = IntPtr.Zero;
        IntPtr friendly = IntPtr.Zero;
        IntPtr description = IntPtr.Zero;
        IntPtr buffer = IntPtr.Zero;
        try
        {
            title = Marshal.StringToHGlobalUni("Plane");
            friendly = Marshal.StringToHGlobalUni("Plane vault key");
            description = Marshal.StringToHGlobalUni("Confirm Windows Hello to open the Plane vault");
            UiPolicy policy = new UiPolicy();
            policy.dwVersion = 1;
            policy.dwFlags = NCRYPT_UI_PROTECT_KEY_FLAG | NCRYPT_UI_FORCE_HIGH_PROTECTION_FLAG;
            policy.pszCreationTitle = title;
            policy.pszFriendlyName = friendly;
            policy.pszDescription = description;
            int size = Marshal.SizeOf(typeof(UiPolicy));
            buffer = Marshal.AllocHGlobal(size);
            Marshal.StructureToPtr(policy, buffer, false);
            return NCryptSetProperty(hKey, "UI Policy", buffer, (uint)size, 0);
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
            if (description != IntPtr.Zero) Marshal.FreeHGlobal(description);
            if (friendly != IntPtr.Zero) Marshal.FreeHGlobal(friendly);
            if (title != IntPtr.Zero) Marshal.FreeHGlobal(title);
        }
    }

    static bool IsCancelled(int status)
    {
        uint code = unchecked((uint)status);
        return code == 0x80090036u || code == 0x80090031u || code == 0x8010006Eu ||
            code == 0x800704C7u || code == 1223u;
    }

    public static string AvailabilityJson()
    {
        IntPtr provider = IntPtr.Zero;
        try
        {
            int status = NCryptOpenStorageProvider(out provider, ProviderName, 0);
            if (status != 0) return "{\"available\":false,\"code\":\"NO_PROVIDER\"}";
            return "{\"available\":true}";
        }
        catch
        {
            return "{\"available\":false,\"code\":\"NO_PROVIDER\"}";
        }
        finally
        {
            if (provider != IntPtr.Zero) NCryptFreeObject(provider);
        }
    }

    public static string CreateFromStdin()
    {
        string input = null;
        byte[] secret = null;
        IntPtr provider = IntPtr.Zero;
        IntPtr key = IntPtr.Zero;
        bool finalized = false;
        bool completed = false;
        IntPtr alg = IntPtr.Zero;
        try
        {
            input = Console.In.ReadLine();
            if (string.IsNullOrEmpty(input)) return Error("BAD_INPUT");
            try
            {
                secret = Convert.FromBase64String(input.Trim());
            }
            catch
            {
                return Error("BAD_INPUT");
            }
            if (secret.Length != 32) return Error("BAD_INPUT");
            int status = NCryptOpenStorageProvider(out provider, ProviderName, 0);
            if (status != 0) return Error("UNAVAILABLE");
            string keyName = "Plane Vault " + Guid.NewGuid().ToString("D");
            status = NCryptCreatePersistedKey(provider, out key, "RSA", keyName, 0, 0);
            if (status != 0)
            {
                key = IntPtr.Zero;
                return Error("CREATE_FAILED");
            }
            if (SetDword(key, "Length", 2048) != 0) return Error("CREATE_FAILED");
            if (SetDword(key, "Key Usage", NCRYPT_ALLOW_DECRYPT_FLAG) != 0) return Error("CREATE_FAILED");
            if (SetUiPolicy(key) != 0) return Error("UI_POLICY_FAILED");
            if (NCryptFinalizeKey(key, 0) != 0) return Error("FINALIZE_FAILED");
            finalized = true;
            alg = Marshal.StringToHGlobalUni("SHA256");
            OaepPadding padding = new OaepPadding();
            padding.pszAlgId = alg;
            padding.pbLabel = IntPtr.Zero;
            padding.cbLabel = 0;
            byte[] output = new byte[256];
            uint written = 0;
            status = NCryptEncrypt(key, secret, (uint)secret.Length, ref padding, output, (uint)output.Length,
                out written, NCRYPT_PAD_OAEP_FLAG);
            if (status != 0 || written == 0 || written > output.Length) return Error("ENCRYPT_FAILED");
            byte[] cipher = new byte[written];
            Buffer.BlockCopy(output, 0, cipher, 0, (int)written);
            Array.Clear(output, 0, output.Length);
            completed = true;
            return "{\"ok\":true,\"keyName\":\"" + keyName + "\",\"ciphertext\":\"" +
                Convert.ToBase64String(cipher) + "\"}";
        }
        catch
        {
            return Error("CREATE_FAILED");
        }
        finally
        {
            if (alg != IntPtr.Zero) Marshal.FreeHGlobal(alg);
            if (key != IntPtr.Zero)
            {
                if (finalized && completed) NCryptFreeObject(key);
                else if (finalized) NCryptDeleteKey(key, 0);
                else NCryptFreeObject(key);
            }
            if (provider != IntPtr.Zero) NCryptFreeObject(provider);
            if (secret != null) Array.Clear(secret, 0, secret.Length);
        }
    }

    public static string DecryptJson(string keyName, string ciphertextBase64)
    {
        if (!IsValidKeyName(keyName)) return Error("BAD_INPUT");
        byte[] input = null;
        byte[] output = new byte[64];
        IntPtr provider = IntPtr.Zero;
        IntPtr key = IntPtr.Zero;
        IntPtr alg = IntPtr.Zero;
        try
        {
            if (string.IsNullOrEmpty(ciphertextBase64) || ciphertextBase64.Length > 1024) return Error("BAD_INPUT");
            try
            {
                input = Convert.FromBase64String(ciphertextBase64);
            }
            catch
            {
                return Error("BAD_INPUT");
            }
            if (input.Length != 256) return Error("BAD_INPUT");
            int status = NCryptOpenStorageProvider(out provider, ProviderName, 0);
            if (status != 0) return Error("UNAVAILABLE");
            status = NCryptOpenKey(provider, out key, keyName, 0, 0);
            if (status != 0)
            {
                key = IntPtr.Zero;
                return Error("KEY_NOT_FOUND");
            }
            alg = Marshal.StringToHGlobalUni("SHA256");
            OaepPadding padding = new OaepPadding();
            padding.pszAlgId = alg;
            padding.pbLabel = IntPtr.Zero;
            padding.cbLabel = 0;
            uint written = 0;
            status = NCryptDecrypt(key, input, (uint)input.Length, ref padding, output, (uint)output.Length,
                out written, NCRYPT_PAD_OAEP_FLAG);
            if (status != 0) return Error(IsCancelled(status) ? "CANCELLED" : "CONFIRMATION_FAILED");
            if (written != 32) return Error("BAD_SECRET");
            byte[] result = new byte[32];
            Buffer.BlockCopy(output, 0, result, 0, 32);
            string json = "{\"ok\":true,\"secret\":\"" + Convert.ToBase64String(result) + "\"}";
            Array.Clear(result, 0, result.Length);
            return json;
        }
        catch
        {
            return Error("CONFIRMATION_FAILED");
        }
        finally
        {
            if (alg != IntPtr.Zero) Marshal.FreeHGlobal(alg);
            if (input != null) Array.Clear(input, 0, input.Length);
            Array.Clear(output, 0, output.Length);
            if (key != IntPtr.Zero) NCryptFreeObject(key);
            if (provider != IntPtr.Zero) NCryptFreeObject(provider);
        }
    }

    public static string DeleteJson(string keyName)
    {
        if (!IsValidKeyName(keyName)) return Error("BAD_INPUT");
        IntPtr provider = IntPtr.Zero;
        IntPtr key = IntPtr.Zero;
        try
        {
            int status = NCryptOpenStorageProvider(out provider, ProviderName, 0);
            if (status != 0) return Error("UNAVAILABLE");
            status = NCryptOpenKey(provider, out key, keyName, 0, 0);
            if (status != 0)
            {
                key = IntPtr.Zero;
                return "{\"ok\":true}";
            }
            status = NCryptDeleteKey(key, 0);
            key = IntPtr.Zero;
            return status == 0 ? "{\"ok\":true}" : Error("DELETE_FAILED");
        }
        catch
        {
            return Error("DELETE_FAILED");
        }
        finally
        {
            if (key != IntPtr.Zero) NCryptFreeObject(key);
            if (provider != IntPtr.Zero) NCryptFreeObject(provider);
        }
    }
}
'@

function Write-Json([string]$value) { [Console]::Out.WriteLine($value) }

switch ($Mode) {
    'availability' {
        try {
            Add-Type -AssemblyName System.Runtime.WindowsRuntime
            [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime] | Out-Null
            [Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType = WindowsRuntime] | Out-Null
            $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
                $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
                $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
            } | Select-Object -First 1)
            $availability = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()
            $availabilityTask = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @($availability))
            if (-not $availabilityTask.Wait(5000)) { Write-Json '{"available":false,"code":"UNAVAILABLE"}'; exit 0 }
            $state = $availabilityTask.Result.ToString()
            if ($state -eq 'NotConfiguredForUser') { Write-Json '{"available":false,"code":"NOT_CONFIGURED"}'; exit 0 }
            if ($state -eq 'DeviceNotPresent') { Write-Json '{"available":false,"code":"NOT_SUPPORTED"}'; exit 0 }
            if ($state -eq 'DisabledByPolicy') { Write-Json '{"available":false,"code":"DISABLED_BY_POLICY"}'; exit 0 }
            if ($state -eq 'DeviceBusy') { Write-Json '{"available":false,"code":"DEVICE_BUSY"}'; exit 0 }
            if ($state -ne 'Available') { Write-Json '{"available":false,"code":"UNAVAILABLE"}'; exit 0 }
            $supported = [Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()
            $supportedTask = $asTask.MakeGenericMethod([bool]).Invoke($null, @($supported))
            if (-not $supportedTask.Wait(5000) -or -not $supportedTask.Result) { Write-Json '{"available":false,"code":"NOT_SUPPORTED"}'; exit 0 }
        } catch {
            Write-Json '{"available":false,"code":"NOT_SUPPORTED"}'
            exit 0
        }
        Write-Json ([PlaneHello]::AvailabilityJson())
        exit 0
    }
    'create' {
        try { Write-Json ([PlaneHello]::CreateFromStdin()) } catch { Write-Json '{"ok":false,"code":"CREATE_FAILED"}' }
        exit 0
    }
    'decrypt' {
        try { Write-Json ([PlaneHello]::DecryptJson($KeyName, $Ciphertext)) } catch { Write-Json '{"ok":false,"code":"CONFIRMATION_FAILED"}' }
        exit 0
    }
    'delete' {
        try { Write-Json ([PlaneHello]::DeleteJson($KeyName)) } catch { Write-Json '{"ok":false,"code":"DELETE_FAILED"}' }
        exit 0
    }
    default {
        Write-Json '{"ok":false,"code":"BAD_MODE"}'
        exit 0
    }
}
