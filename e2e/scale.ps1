# Sets the scaling of each screen of a test machine, in steps above what Windows recommends: scale.ps1 1 0
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Scale {
  [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint f, out uint p, out uint m);
  [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint f, ref uint p, byte[] paths, ref uint m, byte[] modes, IntPtr t);
  [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(byte[] info);
  // Windows Settings uses this request (-4) for its scaling list. It is not in the documentation.
  public static void Set(int[] steps) {
    uint p, m; GetDisplayConfigBufferSizes(2, out p, out m);
    var paths = new byte[p * 72]; var modes = new byte[m * 64];
    QueryDisplayConfig(2, ref p, paths, ref m, modes, IntPtr.Zero);
    for (int i = 0; i < p && i < steps.Length; i++) {
      var info = new byte[24];
      BitConverter.GetBytes(-4).CopyTo(info, 0); BitConverter.GetBytes(24).CopyTo(info, 4);
      Array.Copy(paths, i * 72, info, 8, 12); // the adapter and the source
      BitConverter.GetBytes(steps[i]).CopyTo(info, 20);
      Console.WriteLine("screen " + i + " step " + steps[i] + ": " + DisplayConfigSetDeviceInfo(info));
    }
  }
}
'@
[Scale]::Set([int[]]$args)
Start-Sleep 4
