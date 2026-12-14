## 0.0.64
+ Minor stability improvements.

## 0.0.63
+ Minor updates.

## 0.0.62
+ Added `muna.beta.openai.images.generate` method to use image generation models with our OpenAI-compatible client.
+ Added `muna.beta.openai.images.edit` method to use image editing models with our OpenAI-compatible client.
+ Added `CreatePredictionInput.computeArchitecture` field for overriding the detected compute architecture (e.g. `sm_100`, `gfx942`, `metal4`).
+ Renamed `CreatePredictionInput.clientId` field to `target`.
+ Removed `muna.beta.openai.images.create` method. Use `muna.beta.openai.images.generate` method instead.
+ Upgraded to Function C 0.0.53.

## 0.0.61
+ Added `Parameter.contextLength` field for the maximum context length in tokens of a chat message parameter.
+ Added `PredictionResource.size` field for the resource size in bytes.
+ Added `PredictionRequirements` type and `Prediction.requirements` field describing the hardware a compiled model needs.
+ Added `Parameter.batch` field with `BatchConfig` and `BatchMode` types for batched list parameters.
+ Added support for Hugging Face predictors with `hf:` tags in `muna.predictions` and `muna.predictors.retrieve`.
+ Added persistent caching of prediction configurations so that local predictors can load offline, with token refresh at half-life.
+ Added `tools`, `tool_choice`, and `seed` parameters to `openai.chat.completions.create` method.
+ Added `"none"` reasoning effort to `openai.chat.completions.create` method.
+ Added support for image and audio content parts in `openai.chat.completions.create` messages.
+ Added `reasoning_content` and `tool_calls` to chat completion messages and chunk deltas.
+ Added token usage details to chat completion usage.
+ Added `usage` output support in `openai.embeddings.create` method.
+ Fixed `dimensions` parameter being ignored by `openai.embeddings.create` method.
+ Fixed `MunaAPIError` being exported as a type only, so it can now be used with `instanceof`.
+ Fixed `MunaAPIError` construction failing outside V8 runtimes like Safari and Firefox.
+ Fixed `MunaClient` failing to report API errors with non-JSON or empty response bodies.
+ Fixed streaming requests not raising `MunaAPIError` when the API returns an error status.
+ Fixed crash when constructing a Muna client in browsers where `process` is undefined.
+ Upgraded to Function C 0.0.50.

## 0.0.60
+ Fixed `ReferenceError: exports is not defined` when importing `muna` from Node JS.

## 0.0.59
+ Fixed `muna.predictions.stream` method never yielding any predictions.

## 0.0.58
+ Fixed module resolution error when making local predictions.

## 0.0.57
+ Fixed error when making local prediction caused by cross-origin script download.

## 0.0.56
+ Added support for remote and adaptive `acceleration` in `muna.preditions.create` method.
+ Added support for batched transcription models in `openai.audio.transcriptions.create` method.
+ Fixed bug where array list and image list values are empty when making predictions.
+ Removed `muna.beta.predictions.remote.create` method. Use `muna.predictions.create` method instead.
+ Removed `muna.beta.predictions.remote.stream` method. Use `muna.predictions.stream` method instead.
+ Removed `muna.beta.RemoteAcceleration` type. Use `muna.Acceleration` type instead.
+ Upgraded to Function C 0.0.45.

## 0.0.55
+ Added support for making predictions with `Tensor[]` lists of tensors.
+ Added support for making predictions with `Image[]` lists of images.
+ Upgraded to Function C 0.0.43.

## 0.0.54
+ Added `muna.beta.openai.audio.transcriptions.create` method for using speech-to-text models via our OpenAI-compatible client.
+ Added `muna.beta.openai.images.create` method for using image generation models via our OpenAI-compatible client.
+ Added `Audio` type for creating transcriptions from raw PCM audio buffers.
+ Added support for using `muna` client in web workers.

## 0.0.53
+ Fixed remote predictions failing due to `undefined` prediction.

## 0.0.52
+ Fixed remote predictions resulting in prediction errors.
+ Updated OpenAI client to default to local inference.

## 0.0.51
+ Added `muna.beta.predictions.remote.stream` method to stream remote predictions.
+ Added support for `aac`, `flac`, `mp3`, `opus`, `wav` response formats in `muna.beta.openai.audio.speech.create` function.
+ Refactored `Acceleration` constants to use a `local_` prefix.
+ Refactored `Parameter.type` field to `Parameter.dtype`.
+ Replaced `Parameter.range` field with `Parameter.min` and `Parameter.max` fields.
+ Removed `ParameterDenotation` type.
+ Upgraded to Function C 0.0.41.

## 0.0.50
+ Added `muna.beta.openai.embeddings.create` method for using text embedding predictors via the OpenAI client.
+ Added `muna.beta.openai.audio.speech.create` method for using text-to-speech predictors via the OpenAI client.
+ Added `Parameter.denotation` for inspecting the denotation of predictor parameters (e.g. audio, embeddings).
+ Added `Parameter.sampleRate` for inspecting the sample rate of predictor audio parameters.

## 0.0.49
+ Refactored `muna.beta.chat` OpenAI chat service to `muna.beta.openai.chat`.
+ Upgraded to Function C 0.0.38.

## 0.0.48
+ Fixed `muna.predictions.create` error when an input value is a `boolean`, `boolean[]` or `BoolArray`.

## 0.0.47
+ Added `muna.beta.chat.completions.create` method to create chat completions mirroring the OpenAI client.

## 0.0.46
+ Function is now Muna!

## 0.0.45
+ Refactored `Acceleration` enumeration to be string union type.

## 0.0.44
+ Refactored `AccessMode` type to `PredictorAccess`.
+ Removed `INVALID` predictor status.
+ Removed `Predictor.predictions` field.
+ Removed `Predictor.error` field.
+ Upgraded to Function C 0.0.35.

## 0.0.43
+ Refactored `PROVISIONING` predictor status to `COMPILING`.
+ Removed `Parameter.defaultValue` field.
+ Upgraded to Function C 0.0.34.

## 0.0.42
+ Added `fxn.beta.predictions.remote.create` method for creating predictions on remote GPU servers.
+ Upgraded to Function C 0.0.34.

## 0.0.41
+ Fixed `Function` client not detecting `FXN_ACCESS_KEY` environment variable.
+ Fixed `Function` client not detecting `FXN_API_URL` environment variable.
+ Removed `PREDICTION_FIELDS` constant.

## 0.0.40
+ Function now supports Linux, across `x86_64` and `arm64` architectures.

## 0.0.39
+ Updated `Acceleration` type from string constant to integer enumeration.
+ Updated `Value` type to be a union of plain JavaScript types.
+ Removed `fxn.environmentVariables` field.
+ Removed `fxn.storage` field.
+ Removed `fxn.users.update` method.
+ Removed `fxn.predictors.list` method.
+ Removed `fxn.predictors.search` method.
+ Removed `fxn.predictors.create` method.
+ Removed `fxn.predictors.delete` method.
+ Removed `fxn.predictors.archive` method.
+ Removed `fxn.predictions.toObject` method.
+ Removed `fxn.predictions.toValue` method.
+ Removed `Predictor.type` field.
+ Removed `Predictor.acceleration` field.
+ Removed `Prediction.type` field.
+ Removed `isFunctionValue` type predicate function.
+ Removed `EnvironmentVariable` type.
+ Removed `PredictorType` type.
+ Removed `Profile` type.
+ Removed `UploadType` type.
+ Removed `USER_FIELDS` constant.
+ Removed `PROFILE_FIELDS` constant.
+ Removed `PREDICTOR_FIELDS` constant.
+ Upgraded to Function C 0.0.27.

## 0.0.38
+ Fixed Webpack bundler errors caused by Function.

## 0.0.37
+ Fixed package install error due to missing dependencies.

## 0.0.36
+ Fixed package install error due to required script excluded from packaging process.

## 0.0.35
+ Added edge prediction support on Node.js when running on macOS and Windows. Linux coming soon!
+ Improved edge predictor memory consumption when predictors input and output tensors.
+ Fixed `fxn.predictions.create` method with large input images resulting in `413 Payload Too Large` error.
+ Fixed `Prediction.configuration` being populated with invalid token when edge prediction is created with `null` configuration identifier.
+ Refactored `Acceleration` type from enumeration to string literal.
+ Refactored `AccessMode` type from enumeration to string literal.
+ Refactored `PredictorStatus` type from enumeration to string literal.
+ Refactored `PredictorType` type from enumeration to string literal.
+ Refactored `UploadType` type from enumeration to string literal.
+ Updated `Image.data` field type to `Uint8ClampedArray`.
+ Upgraded to Function C 0.0.26.

## 0.0.34
+ Added `Image.channels` field for inspecting image channel count.
+ Fixed edge prediction output `Image` having incorrect `width` and `height`.
+ Upgraded to Function C 0.0.20.

## 0.0.33
+ Fixed edge prediction errors caused by request backpressure while the predictor is being loaded.
+ Upgraded to Function C 0.0.19.

## 0.0.32
+ Fixed `isFunctionValue` type guard function returning `false` for `null` Function values.

## 0.0.31
+ Upgraded to Function C 0.0.18.

## 0.0.30
+ Added support for making edge predictions on `ImageData` input values.
+ Fixed `fxn.predictors.retrieve` not populating signature output parameter `schema`.

## 0.0.29
+ Fixed error when making edge predictions with image input values.

## 0.0.28
+ Fixed prediction proxying errors when large prediction input values are uploaded.
+ Refactored `toFunctionValue` function to `fxn.predictions.toValue` method.
+ Refactored `toPlainValue` function to `fxn.predictions.toObject` method.

## 0.0.27
+ Minor updates.

## 0.0.26
+ Added `CreatePredictionInput.client` field for overriding client identifier when making predictions.
+ Added `CreatePredictionInput.configuration` field for overriding configuration identifier when making predictions.
+ Added `PredictionResource.name` field for handling resources with required file names.
+ Fixed certain edge predictors failing to be loaded on Google Chrome due to size restrictions.

## 0.0.25
+ Removed `AccessMode.Protected` access mode. Use `AccessMode.Public` or `AccessMode.Private` instead.
+ Removed `PredictionResource.id` field as it is no longer used.

## 0.0.24
+ Added `PredictionResource.type` field for inspecting the type of a prediction resource.

## 0.0.23
+ Added experimental support for running on-device predictions in the browser with WebAssembly!
+ Added `fxn.predictions.delete` method to delete a loaded edge predictor from memory.
+ Added `bigint` support for prediction inputs and outputs.
+ Added `Tensor` type for working with tensors.
+ Fixed `fxn.predictions.create` wrongly returning scalar result for single-element vector output.
+ Fixed `fxn.predictors.list` returning `null` when listing organization predictors.
+ Removed `CloudPrediction` interface. Use `Prediction` interface instead.
+ Removed `EdgePrediction` interface. Use `Prediction` interface instead.
+ Removed `ToFunctionValueInput.shape` input field. Use `Tensor` type instead.

## 0.0.22
+ Added `AccessMode.Protected` enumeration member for working with protected predictors.

## 0.0.21
+ Added `Function.predictions.stream` method to create a streaming prediction.

## 0.0.20
+ Added `Parameter.schema` field for inspecting the JSON schema for `dict` and `list` parameters.

## 0.0.19
+ Added support for making predictions in Vercel Serverless Functions using their edge Runtime.

## 0.0.18
+ Refactored `Predictor.readme` field to `card`.

## 0.0.17
+ Added `Dtype.null` constant for working with `null` prediction values.
+ Added support for `ArrayBuffer` instances as prediction inputs.
+ Fixed `isFunctionValue` utility method throwing error on `null` input.

## 0.0.16
+ Added support for using `TypedArray` instances as prediction inputs and outputs.
+ Added `isFunctionValue` utility method for checking whether a `value` is a Function value.
+ Refactored `Feature` type to `Value` to improve clarity.
+ Refactored `FeatureValue` type to `PlainValue` to improve clarity.
+ Refactored `UploadType.Feature` enumeration member to `UploadType.Value`.
+ Refactored `featureFromValue` function to `toFunctionValue`.
+ Refactored `featureToValue` function to `toPlainValue`.

## 0.0.15
+ Fixed `fxn.environmentVariables.list` method throwing error.

## 0.0.14
+ Added UMD script for using Function without a bundler.

## 0.0.13
+ Minor stability updates.

## 0.0.12
+ Minor stability updates.

## 0.0.11
+ Added support for Vercel Edge runtime.
+ Fixed `Parameter.enumeration` field type to be `EnumerationMember[]` instead of `EnumerationMember`.

## 0.0.10
+ Added `featureFromValue` function for creating a prediction feature from a JavaScript value.
+ Added `featureToValue` function for creating a JavaScript value from a prediction feature.

## 0.0.9
+ Fixed `crypto` exception when calling `Function.predictions.create` in a web browser.

## 0.0.8
+ Removed `CreatePredictionInput.features` input field. Use `CreatePredictionInput.inputs` input field instead.
+ Removed `PREDICTION_FIELDS_RAW` constant. Use `PREDICTION_FIELDS` constant instead.
+ Removed `ParameterInput` type.

## 0.0.7
+ Added `EnumerationMember` class for working with parameters that are enumeration values.
+ Added `Parameter.enumeration` field for inspecting parameters which hold enumeration values.
+ Added `Parameter.defaultValue` field for inspecting the default value of a predictor parameter.
+ Renamed `Dtype.3d` data type to `model`.
+ Removed `Parameter.stringDefault` field. Use `Parameter.defaultValue` field instead.
+ Removed `Parameter.intDefault` field. Use `Parameter.defaultValue` field instead.
+ Removed `Parameter.floatDefault` field. Use `Parameter.defaultValue` field instead.
+ Removed `Parameter.boolDefault` field. Use `Parameter.defaultValue` field instead.

## 0.0.6
+ Added `Predictor.predictions` field for inspecting the number of predictions made with a predictor.
+ Added `Predictor.readme` field for inspecting the predictor README from the predictor notebook.
+ Fixed `Predictor.error` field not being populated for `INVALID` predictors.

## 0.0.5
+ Fixed `Function.predictors.list` function raising errors.
+ Fixed `Function.storage.createUploadUrl` function raising errors.

## 0.0.4
+ Added `EnvironmentVariable` type for managing predictor environment variables.
+ Added `Function.environmentVariables` service for managing global predictor environment variables.
+ Added `CreatePredictorInput.overwrite` input field for overwriting an existing predictor with the same tag.

## 0.0.3
+ Removed `Predictor.topics` field.

## 0.0.2
+ Populating API.

## 0.0.1
+ First pre-release.
