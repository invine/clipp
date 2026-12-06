"use strict";

// Resolve the Android N-API add-on through the installed APK's native library directory.
process.dlopen(module, process.argv[2]);
