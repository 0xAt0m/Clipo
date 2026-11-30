cmake_minimum_required(VERSION 3.16)
project(clipo_voix C CXX)
# SHERPA_DIR : archive « win-x64-static-MT-Release » de sherpa-onnx.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded")
add_executable(clipo-voix clipo-voix.c)
target_include_directories(clipo-voix PRIVATE ${SHERPA_DIR}/include)
file(GLOB SHERPA_LIBS ${SHERPA_DIR}/lib/*.lib ${SHERPA_DIR}/lib/*.a)
target_link_libraries(clipo-voix PRIVATE ${SHERPA_LIBS})
