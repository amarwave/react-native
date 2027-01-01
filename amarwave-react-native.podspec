require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name         = 'amarwave-react-native'
  s.version      = package['version']
  s.summary      = package['description']
  s.homepage     = 'https://amarwave.com'
  s.license      = package['license']
  s.author       = 'AmarWave'
  s.source       = { :git => 'https://github.com/amarwave/react-native.git', :tag => "v#{s.version}" }
  s.platforms    = { :ios => '12.4' }
  s.source_files = 'ios/*.{h,m}'
  s.frameworks   = 'AVFoundation', 'CallKit', 'PushKit', 'UIKit'
  s.requires_arc = true
  s.dependency 'React-Core'
end
