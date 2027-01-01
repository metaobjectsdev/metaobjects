- **csharp: embed the MetaObjects icon in every published NuGet package.**
  `server/csharp/Directory.Build.props` now sets `<PackageIcon>icon.png</PackageIcon>` and packs
  `server/csharp/icon.png` (128×128 PNG) into all five published NuGet packages (`MetaObjects`,
  `MetaObjects.Render`, `MetaObjects.Codegen`, `MetaObjects.AspNetCore`, and `MetaObjects.Cli`).
