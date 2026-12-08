#!/usr/bin/env ruby
# Writes Demo.xcodeproj next to this file. Run once, then `sim-note wire Demo.xcodeproj`.
require "xcodeproj"

dir = __dir__
project = Xcodeproj::Project.new(File.join(dir, "Demo.xcodeproj"))
target = project.new_target(:application, "Demo", :ios, "17.0")
group = project.main_group.new_group("Demo", "Demo")
target.add_file_references([group.new_file("DemoApp.swift")])
target.build_configurations.each do |config|
  config.build_settings.merge!(
    "PRODUCT_BUNDLE_IDENTIFIER" => "dev.simnote.demo",
    "GENERATE_INFOPLIST_FILE" => "YES",
    "INFOPLIST_KEY_UILaunchScreen_Generation" => "YES",
    "INFOPLIST_KEY_UIApplicationSceneManifest_Generation" => "YES",
    "SWIFT_VERSION" => "5.0",
    "MARKETING_VERSION" => "1.0",
    "CURRENT_PROJECT_VERSION" => "1",
    "CODE_SIGN_STYLE" => "Automatic",
    "TARGETED_DEVICE_FAMILY" => "1"
  )
end
project.save
puts "wrote #{File.join(dir, 'Demo.xcodeproj')}"
