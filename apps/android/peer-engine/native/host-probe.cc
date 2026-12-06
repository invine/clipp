#include <jni.h>
#include <node.h>
#include <v8.h>

#include <memory>
#include <string>
#include <vector>

namespace {

enum ProbeFailure : int {
  kInitializeNode = 11,
  kCreateEnvironment = 12,
  kLoadEntry = 13,
  kRunEntry = 14,
};

std::string FromJava(JNIEnv* env, jstring value) {
  const char* utf = env->GetStringUTFChars(value, nullptr);
  if (utf == nullptr) return {};
  std::string result(utf);
  env->ReleaseStringUTFChars(value, utf);
  return result;
}

int RunHost(const std::string& entry, const std::string& addon, int socket = -1) {
  using namespace node::ProcessInitializationFlags;
  static const auto process = node::InitializeOncePerProcess({"clipp-peer-host"}, {
      kDisableNodeOptionsEnv, kNoDefaultSignalHandling, kNoStdioInitialization,
      kNoAdjustResourceLimits,
  });
  if (process->early_return() || process->platform() == nullptr)
    return kInitializeNode;

  int failure = 0;
  std::vector<std::string> errors;
  std::vector<std::string> arguments{"clipp-peer-host", entry, addon};
  if (socket >= 0) arguments.push_back(std::to_string(socket));
  auto setup = node::CommonEnvironmentSetup::Create(
      process->platform(), &errors, arguments, process->exec_args(),
      static_cast<node::EnvironmentFlags::Flags>(
          node::EnvironmentFlags::kNoGlobalSearchPaths |
          node::EnvironmentFlags::kNoCreateInspector));
  if (!setup) return kCreateEnvironment;

  auto* isolate = setup->isolate();
  auto* env = setup->env();
  v8::Locker lock(isolate);
  v8::Isolate::Scope isolate_scope(isolate);
  v8::HandleScope handles(isolate);
  v8::Context::Scope context_scope(setup->context());

  node::SetProcessExitHandler(env, [&failure](node::Environment* current, int code) {
    failure = code == 0 ? kRunEntry : code;
    node::Stop(current);
  });
  if (node::LoadEnvironment(env, node::StartExecutionCallback{}).IsEmpty())
    return kLoadEntry;

  int result = node::SpinEventLoop(env).FromMaybe(kRunEntry);
  node::Stop(env);
  return failure == 0 ? result : failure;
}

}  // namespace

extern "C" JNIEXPORT jint JNICALL
Java_com_clipp_app_PeerHostProbeService_runNative(
    JNIEnv* env, jclass, jstring entry, jstring addon) {
  const auto entry_path = FromJava(env, entry);
  const auto addon_path = FromJava(env, addon);
  if (entry_path.empty() || addon_path.empty()) return kLoadEntry;
  return RunHost(entry_path, addon_path);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_clipp_app_ServicePeerEngineWorker_runNative(
    JNIEnv* env, jclass, jstring entry, jstring addon, jint socket) {
  const auto entry_path = FromJava(env, entry);
  const auto addon_path = FromJava(env, addon);
  if (entry_path.empty() || addon_path.empty() || socket < 0) return kLoadEntry;
  return RunHost(entry_path, addon_path, socket);
}
