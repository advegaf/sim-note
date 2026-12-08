#!/usr/bin/env ruby
# Adds the SimNote package to an Xcode project: copies the package next to the
# project and links it to one app target. Run through `sim-note wire`.
#
# The xcodeproj gem is used only to read ids. Saving through it re-sorts the whole
# file (a 1,100 line diff on a real project), so the six additions are text inserts.
require 'xcodeproj'
require 'fileutils'

project_path, target_name = ARGV
abort 'usage: wire.rb <App.xcodeproj> [target]' unless project_path

source = File.expand_path('../swift/SimNote', __dir__)
dest = File.join(File.dirname(File.expand_path(project_path)), 'Packages', 'SimNote')
FileUtils.rm_rf(dest)
FileUtils.mkdir_p(File.dirname(dest))
FileUtils.cp_r(source, dest)
FileUtils.rm_rf(File.join(dest, '.build'))
version = `git -C #{File.dirname(source)} rev-parse --short HEAD`.strip
File.write(File.join(dest, 'VERSION'), "#{version}\n")

project = Xcodeproj::Project.open(project_path)
apps = project.targets.select { |t| t.respond_to?(:product_type) && t.product_type == 'com.apple.product-type.application' }
target = target_name ? project.targets.find { |t| t.name == target_name } : apps.first
abort "no app target#{" named #{target_name}" if target_name} in #{project_path}" unless target

bundle_id = [target, project].map { |o| o.build_configuration_list['Debug']&.build_settings&.[]('PRODUCT_BUNDLE_IDENTIFIER') }.compact.first.to_s

if target.package_product_dependencies.any? { |d| d.product_name == 'SimNote' }
  puts "SimNote already linked to #{target.name}; package files refreshed (#{version})"
  puts "bundle-id: #{bundle_id}"
  exit 0
end

pbxproj = File.join(project_path, 'project.pbxproj')
text = File.read(pbxproj)
ref_id, product_id, file_id = Array.new(3) { project.generate_uuid }

# Insert `line` right after the first match of `anchor` found at or after `from`.
insert = lambda do |anchor, line, from = 0|
  at = text.index(anchor, from) or abort "wire: could not find #{anchor.inspect} in project.pbxproj"
  text.insert(at + anchor.length, line)
end

# Add `entry` to the list `key = (` inside the object block starting at `block`,
# creating the list before `before_key` when the block has none.
add_to_list = lambda do |block, key, entry, before_key|
  start = text.index(block) or abort "wire: could not find #{block.inspect}"
  close = text.index("\n\t\t};", start)
  list = text.index("#{key} = (\n", start)
  if list && list < close
    insert.call("#{key} = (\n", entry, start)
  else
    at = text.index("\t\t\t#{before_key} = ", start)
    abort "wire: no #{before_key} in #{block}" unless at && at < close
    text.insert(at, "\t\t\t#{key} = (\n#{entry}\t\t\t);\n")
  end
end

insert.call("/* Begin PBXBuildFile section */\n",
            "\t\t#{file_id} /* SimNote in Frameworks */ = {isa = PBXBuildFile; productRef = #{product_id} /* SimNote */; };\n")
add_to_list.call("#{target.frameworks_build_phase.uuid} /* Frameworks */ = {", 'files',
                 "\t\t\t\t#{file_id} /* SimNote in Frameworks */,\n", 'runOnlyForDeploymentPostprocessing')
add_to_list.call("#{target.uuid} /* #{target.name} */ = {\n\t\t\tisa = PBXNativeTarget;", 'packageProductDependencies',
                 "\t\t\t\t#{product_id} /* SimNote */,\n", 'productName')
add_to_list.call("#{project.root_object.uuid} /* Project object */ = {", 'packageReferences',
                 "\t\t\t\t#{ref_id} /* XCLocalSwiftPackageReference \"SimNote\" */,\n", 'productRefGroup')

sections = "/* Begin XCLocalSwiftPackageReference section */\n" \
           "\t\t#{ref_id} /* XCLocalSwiftPackageReference \"SimNote\" */ = {\n" \
           "\t\t\tisa = XCLocalSwiftPackageReference;\n\t\t\trelativePath = Packages/SimNote;\n\t\t};\n" \
           "/* End XCLocalSwiftPackageReference section */\n\n"
product = "\t\t#{product_id} /* SimNote */ = {\n\t\t\tisa = XCSwiftPackageProductDependency;\n\t\t\tproductName = SimNote;\n\t\t};\n"
if text.include?('/* Begin XCSwiftPackageProductDependency section */')
  insert.call("/* Begin XCSwiftPackageProductDependency section */\n", product)
else
  sections += "/* Begin XCSwiftPackageProductDependency section */\n#{product}/* End XCSwiftPackageProductDependency section */\n\n"
end
anchor = ['/* Begin XCRemoteSwiftPackageReference section */', '/* Begin XCSwiftPackageProductDependency section */']
         .find { |a| text.include?(a) }
if anchor
  text.insert(text.index(anchor), sections)
else
  text.insert(text.rindex("\t};\n\trootObject"), sections)
end

File.write(pbxproj, text)
Xcodeproj::Project.open(project_path) # fails loudly if the edit broke the file
puts "SimNote #{version} linked to #{target.name}"
puts 'Add to the app entry point, inside the launch code:'
puts "  #if DEBUG && canImport(SimNote)\n  SimNote.start()\n  #endif"
puts 'and at the top of that file:'
puts "  #if DEBUG && canImport(SimNote)\n  import SimNote\n  #endif"
puts "bundle-id: #{bundle_id}"
