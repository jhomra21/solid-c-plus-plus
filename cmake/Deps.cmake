# Pinned third-party downloads (D-28, plan section 1 "Build system").
#
# scx_dependency(<name>) reads deps.lock.json, downloads the entry's url, refuses a SHA-256
# mismatch, and unpacks it with FetchContent. It sets scx_<name>_SOURCE_DIR in the caller and
# never calls add_subdirectory: the caller decides how to build the source.
#
# Ways it can fail, each with its own message:
#   1. the lock file does not exist
#   2. the lock file is not valid JSON, or has no "dependencies" object
#   3. no entry with that name
#   4. the entry is "pending-ci" or has no url (V8 before the workflow has published it)
#   5. the entry has no sha256, or it is not 64 hex digits
#   6. the download fails (network, 404, bad file:// path)
#   7. the downloaded file does not match the sha256 (the file is deleted so it is never reused)
include_guard(GLOBAL)

include(FetchContent)

get_filename_component(_scx_default_lock "${CMAKE_CURRENT_LIST_DIR}/../deps.lock.json" ABSOLUTE)
set(SCX_DEPS_LOCK_FILE "${_scx_default_lock}" CACHE FILEPATH "Pinned dependency list read by scx_dependency")

function(_scx_deps_fail message)
  message(FATAL_ERROR "scx_dependency: ${message}")
endfunction()

function(_scx_deps_read_entry name out_entry)
  set(lock "${SCX_DEPS_LOCK_FILE}")
  if(NOT EXISTS "${lock}")
    _scx_deps_fail("lock file ${lock} does not exist")
  endif()
  file(READ "${lock}" json)
  string(JSON dependencies ERROR_VARIABLE error GET "${json}" dependencies)
  if(error)
    _scx_deps_fail("${lock} is not valid JSON or has no 'dependencies' object (${error})")
  endif()
  string(JSON entry ERROR_VARIABLE error GET "${dependencies}" "${name}")
  if(error)
    string(JSON count LENGTH "${dependencies}")
    set(known "")
    if(count GREATER 0)
      math(EXPR last "${count} - 1")
      foreach(index RANGE ${last})
        string(JSON member MEMBER "${dependencies}" ${index})
        list(APPEND known "${member}")
      endforeach()
    endif()
    _scx_deps_fail("no dependency named '${name}' in ${lock}. Known: ${known}")
  endif()
  set(${out_entry} "${entry}" PARENT_SCOPE)
endfunction()

function(_scx_deps_field entry name field out_value)
  string(JSON value ERROR_VARIABLE error GET "${entry}" "${field}")
  if(error)
    string(JSON status ERROR_VARIABLE status_error GET "${entry}" status)
    if(NOT status_error AND field STREQUAL "url")
      _scx_deps_fail("'${name}' is not available yet (status: ${status}). It must be built and published first; see tools/build/README.md")
    endif()
    _scx_deps_fail("'${name}' has no '${field}' in the lock file")
  endif()
  set(${out_value} "${value}" PARENT_SCOPE)
endfunction()

function(_scx_deps_download name version url sha256 out_archive)
  get_filename_component(file_name "${url}" NAME)
  set(archive "${CMAKE_BINARY_DIR}/scx-downloads/${name}-${version}/${file_name}")
  if(NOT EXISTS "${archive}")
    file(DOWNLOAD "${url}" "${archive}" STATUS status TLS_VERIFY ON)
    list(GET status 0 code)
    list(GET status 1 reason)
    if(NOT code EQUAL 0)
      file(REMOVE "${archive}")
      _scx_deps_fail("download of '${name}' failed from ${url}: ${reason}")
    endif()
  endif()
  file(SHA256 "${archive}" actual)
  string(TOLOWER "${sha256}" expected)
  if(NOT actual STREQUAL expected)
    file(REMOVE "${archive}")
    _scx_deps_fail("SHA-256 mismatch for '${name}' ${version} from ${url}\n  expected ${expected}\n  actual   ${actual}\nThe download was deleted. Fix deps.lock.json only if you have verified the new file.")
  endif()
  set(${out_archive} "${archive}" PARENT_SCOPE)
endfunction()

function(scx_dependency name)
  _scx_deps_read_entry("${name}" entry)
  _scx_deps_field("${entry}" "${name}" version version)
  _scx_deps_field("${entry}" "${name}" url url)
  _scx_deps_field("${entry}" "${name}" sha256 sha256)
  if(NOT sha256 MATCHES "^[0-9a-fA-F]+$" OR NOT sha256 MATCHES "^................................................................$")
    _scx_deps_fail("'${name}' has a malformed sha256 '${sha256}'; expected 64 hex digits")
  endif()
  _scx_deps_download("${name}" "${version}" "${url}" "${sha256}" archive)

  string(TOLOWER "${sha256}" expected)
  # SOURCE_SUBDIR points at a directory that does not exist, so MakeAvailable never add_subdirectory()s it.
  FetchContent_Declare(scx_${name} URL "${archive}" URL_HASH SHA256=${expected} SOURCE_SUBDIR scx-no-cmake-build)
  FetchContent_MakeAvailable(scx_${name})
  FetchContent_GetProperties(scx_${name} SOURCE_DIR source_dir)
  set(scx_${name}_SOURCE_DIR "${source_dir}" PARENT_SCOPE)
endfunction()
