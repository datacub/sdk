Pod::Spec.new do |s|
  s.name             = 'datacub'
  s.version          = '1.0.1' # x-release-please-version
  s.summary          = 'datacub product analytics for Flutter.'
  s.homepage         = 'https://datacub.to'
  s.license          = { :file => '../LICENSE' }
  s.author           = { 'datacub' => 'support@datacub.to' }
  s.source           = { :path => '.' }
  s.source_files     = 'datacub/Sources/datacub/**/*.swift'
  s.resource_bundles = { 'datacub_privacy' => ['datacub/Sources/datacub/PrivacyInfo.xcprivacy'] }
  s.dependency 'Flutter'
  s.platform         = :ios, '12.0'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.swift_version    = '5.0'
end
