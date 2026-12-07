import {
  type ArgonParameters,
  asArgonParameters,
  bytesHex,
  hexBytes,
  legacyPasswordBytes,
  MAX_PASSWORD_BYTES,
  passwordBytes
} from '../../common/passwordProtocol'

export interface NativeArgonInput {
  password: Uint8Array
  salt: Uint8Array
  memory: number
  iterations: number
  parallelism: number
  hashLength: number
  version: number
}
export async function nativePasswordKdf(
  password: string,
  parameters: ArgonParameters,
  derive: (input: NativeArgonInput) => Promise<Uint8Array>,
  { asGiven = false }: { asGiven?: boolean } = {}
): Promise<string> {
  const p = asArgonParameters(parameters)
  const bytes = asGiven
    ? legacyPasswordBytes(password)
    : passwordBytes(password)
  if (bytes.length > MAX_PASSWORD_BYTES) {
    bytes.fill(0)
    throw new Error('Password is too long')
  }
  try {
    const result = await derive({
      password: bytes,
      salt: hexBytes(p.salt),
      memory: p.memoryKiB,
      iterations: p.iterations,
      parallelism: p.parallelism,
      hashLength: p.hashLength,
      version: p.version
    })
    if (result.length !== 32)
      throw new Error('Password hashing returned an invalid result')
    const encoded = bytesHex(result)
    result.fill(0)
    return encoded
  } finally {
    bytes.fill(0)
  }
}
