- **loader: clear error when a metadata file omits the top-level `metadata:` / `metadata.root`
  wrapper (`ERR_ROOT_NOT_METADATA`), in all six languages.** A YAML or JSON metadata file whose
  first key is a declaration such as `object.entity` without a surrounding `metadata:` /
  `metadata.root` wrapper previously crashed TypeScript (`root.objects is not a function`) and C#
  (`InvalidCastException`), failed with a misleading child-placement error in Java and Kotlin, and
  loaded silently as a malformed root in Python and Rust. Every port's loader now refuses the file
  with `ERR_ROOT_NOT_METADATA`, naming the file, the key it found first, and the smallest valid
  opening (`metadata:` / `children:` for YAML, `metadata.root` / `children` for JSON). Valid files
  starting with `metadata:` or `metadata.root` continue to load unchanged.
