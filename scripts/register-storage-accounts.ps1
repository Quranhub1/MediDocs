[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)]
  [ValidatePattern('^https://')]
  [string]$GatewayUrl
)

$ErrorActionPreference = 'Stop'
$GatewayUrl = $GatewayUrl.TrimEnd('/')

function Convert-SecureStringToPlainText([Security.SecureString]$Value) {
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Read-RequiredValue([string]$Prompt, [string]$Default = '') {
  if ($Default) {
    $value = Read-Host "$Prompt [$Default]"
    if ([string]::IsNullOrWhiteSpace($value)) { return $Default }
  } else {
    $value = Read-Host $Prompt
  }
  if ([string]::IsNullOrWhiteSpace($value)) { throw "$Prompt is required." }
  return $value.Trim()
}

$serviceToken = $env:MEDIDOCS_STORAGE_SECRET
if ([string]::IsNullOrWhiteSpace($serviceToken)) {
  $secureToken = Read-Host 'Storage gateway admin token' -AsSecureString
  $serviceToken = Convert-SecureStringToPlainText $secureToken
}
if ([string]::IsNullOrWhiteSpace($serviceToken)) { throw 'Storage gateway admin token is required.' }

$headers = @{ Authorization = "Bearer $serviceToken"; 'Content-Type' = 'application/json' }
$results = @()

try {
  Write-Host 'Backblaze B2 account registration'
  $b2Email = Read-RequiredValue 'Backblaze account email' 'dailyearners1234@gmail.com'
  $b2Bucket = Read-RequiredValue 'Backblaze bucket name' 'medidocs2'
  $b2KeyId = Read-RequiredValue 'Backblaze Key ID'
  $b2Endpoint = Read-RequiredValue 'Backblaze S3 endpoint (must match this bucket region)'
  $b2Region = Read-RequiredValue 'Backblaze region code'
  $b2SecureKey = Read-Host 'Backblaze Application Key (secret)' -AsSecureString
  $b2Secret = Convert-SecureStringToPlainText $b2SecureKey
  $b2Body = @{
    provider = 'backblaze-b2'
    label = "Backblaze B2 - $b2Bucket"
    accountEmail = $b2Email
    bucketName = $b2Bucket
    endpoint = $b2Endpoint
    region = $b2Region
    keyId = $b2KeyId
    applicationKey = $b2Secret
    capacityBytes = 10000000000
  } | ConvertTo-Json -Compress
  $b2Result = Invoke-RestMethod -Method Post -Uri "$GatewayUrl/v1/admin/accounts" -Headers $headers -Body $b2Body
  $results += [pscustomobject]@{ Provider='backblaze-b2'; AccountId=$b2Result.account.id; BucketId=$b2Result.bucket.id; Status=$b2Result.account.status; Error=$null }
}
catch {
  $results += [pscustomobject]@{ Provider='backblaze-b2'; AccountId=$null; BucketId=$null; Status='failed'; Error=$_.Exception.Message }
}
finally {
  $b2Secret = $null
  $b2Body = $null
  $b2SecureKey = $null
}

try {
  Write-Host 'IDrive e2 account registration'
  $e2Bucket = Read-RequiredValue 'IDrive e2 bucket name'
  $e2KeyId = Read-RequiredValue 'IDrive e2 Access Key ID'
  $e2Endpoint = Read-RequiredValue 'IDrive e2 S3 endpoint' 'https://s3.us-west-4.idrivee2.com'
  $e2Region = Read-RequiredValue 'IDrive e2 region' 'us-west-4'
  $e2CapacityGb = [double](Read-RequiredValue 'IDrive e2 MediDocs capacity in GB')
  if ($e2CapacityGb -le 0 -or $e2CapacityGb -gt 10) { throw 'IDrive e2 capacity must be greater than 0 and no more than 10 GB.' }
  $e2SecureKey = Read-Host 'IDrive e2 Secret Access Key (secret)' -AsSecureString
  $e2Secret = Convert-SecureStringToPlainText $e2SecureKey
  $e2Body = @{
    provider = 'idrive-e2'
    label = "IDrive e2 - $e2Bucket"
    bucketName = $e2Bucket
    endpoint = $e2Endpoint
    region = $e2Region
    keyId = $e2KeyId
    applicationKey = $e2Secret
    capacityBytes = [long][math]::Round($e2CapacityGb * 1000000000)
  } | ConvertTo-Json -Compress
  $e2Result = Invoke-RestMethod -Method Post -Uri "$GatewayUrl/v1/admin/accounts" -Headers $headers -Body $e2Body
  $results += [pscustomobject]@{ Provider='idrive-e2'; AccountId=$e2Result.account.id; BucketId=$e2Result.bucket.id; Status=$e2Result.account.status; Error=$null }
}
catch {
  $results += [pscustomobject]@{ Provider='idrive-e2'; AccountId=$null; BucketId=$null; Status='failed'; Error=$_.Exception.Message }
}
finally {
  $e2Secret = $null
  $e2Body = $null
  $e2SecureKey = $null
  $serviceToken = $null
  $headers = $null
}

Write-Host ''
Write-Host 'Registration results (credentials are not displayed):'
$results | Format-Table -AutoSize
Write-Host 'Both registrations are created paused. Do not activate or allocate until provider verification and delivery support are complete.'
