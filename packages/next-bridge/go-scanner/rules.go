package main

import (
	"go/types"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

// knownRules lists the built-in validations and aliases of go-playground/validator v10.30.1, the
// version required by the SDK. The validator panics on any other rule.
var knownRules = func() map[string]bool {
	rules := map[string]bool{}
	for _, rule := range strings.Fields(`
		iscolor country_code eu_country_code required required_if required_unless skip_unless
		required_with required_with_all required_without required_without_all excluded_if
		excluded_unless excluded_with excluded_with_all excluded_without excluded_without_all isdefault
		len min max eq eq_ignore_case ne ne_ignore_case lt lte gt gte eqfield eqcsfield necsfield
		gtcsfield gtecsfield ltcsfield ltecsfield nefield gtefield gtfield ltefield ltfield
		fieldcontains fieldexcludes alpha alphaspace alphanum alphanumspace alphaunicode
		alphanumunicode boolean numeric number hexadecimal hexcolor rgb rgba hsl hsla e164 email url
		http_url https_url uri urn_rfc2141 file filepath base32 base64 base64url base64rawurl contains
		containsany containsrune excludes excludesall excludesrune startswith endswith startsnotwith
		endsnotwith image isbn isbn10 isbn13 issn eth_addr eth_addr_checksum btc_addr btc_addr_bech32
		uuid uuid3 uuid4 uuid5 uuid_rfc4122 uuid3_rfc4122 uuid4_rfc4122 uuid5_rfc4122 ulid md4 md5
		sha256 sha384 sha512 ripemd128 ripemd160 tiger128 tiger160 tiger192 ascii printascii multibyte
		datauri latitude longitude ssn ipv4 ipv6 ip cidrv4 cidrv6 cidr tcp4_addr tcp6_addr tcp_addr
		udp4_addr udp6_addr udp_addr ip4_addr ip6_addr ip_addr unix_addr uds_exists mac hostname
		hostname_rfc1123 fqdn unique oneof oneofci html html_encoded url_encoded dir dirpath json jwt
		hostname_port port lowercase uppercase datetime timezone iso3166_1_alpha2 iso3166_1_alpha2_eu
		iso3166_1_alpha3 iso3166_1_alpha3_eu iso3166_1_alpha_numeric iso3166_1_alpha_numeric_eu
		iso3166_2 iso4217 iso4217_numeric bcp47_language_tag postcode_iso3166_alpha2
		postcode_iso3166_alpha2_field bic_iso_9362_2014 bic semver dns_rfc1035_label credit_card cve
		luhn_checksum mongodb mongodb_connection_string cron spicedb ein validateFn
	`) {
		rules[rule] = true
	}
	return rules
}()

// structuralRules are handled by the validator's tag parser, so they cannot be alternatives.
var structuralRules = []string{"dive", "keys", "endkeys", "omitempty", "omitnil", "omitzero", "structonly", "nostructlevel"}

var omitRules = []string{"omitempty", "omitnil", "omitzero"}

// conditionalRules look at other fields to decide whether a value must be there.
var conditionalRules = strings.Fields(`
	required_if required_unless required_with required_with_all required_without required_without_all
	excluded_if excluded_unless excluded_with excluded_with_all excluded_without excluded_without_all skip_unless
`)

// uploadRules are the rules for a *bridge.Upload, and uploadsRules the ones for a []*bridge.Upload.
// The validator sees a struct and a slice, on which most other rules panic or always fail.
var (
	uploadRules  = slices.Concat(conditionalRules, omitRules, []string{"required", "structonly", "nostructlevel"})
	uploadsRules = slices.Concat(conditionalRules, omitRules, strings.Fields("required len min max eq ne lt lte gt gte"))
)

func parseRules(tag string) []ValidateRule {
	rules := []ValidateRule{}
	if tag == "" {
		return rules
	}
	for part := range strings.SplitSeq(tag, ",") {
		var alternatives []ValidateRule
		for alternative := range strings.SplitSeq(part, "|") {
			name, param, hasParam := strings.Cut(alternative, "=")
			rule := ValidateRule{Rule: name}
			if hasParam {
				param = strings.NewReplacer("0x2C", ",", "0x7C", "|").Replace(param)
				rule.Param = &param
			}
			alternatives = append(alternatives, rule)
		}
		if len(alternatives) == 1 {
			rules = append(rules, alternatives[0])
		} else {
			rules = append(rules, ValidateRule{AnyOf: alternatives})
		}
	}
	return rules
}

// unknownRules returns the rules of a tag that would make the validator panic.
func unknownRules(tag string) []string {
	if tag == "-" {
		return nil
	}
	var unknown []string
	rules := parseRules(tag)
	inKeys := false
	for i, rule := range rules {
		if rule.AnyOf != nil {
			for _, alternative := range rule.AnyOf {
				if !knownRules[alternative.Rule] {
					unknown = append(unknown, alternative.Rule)
				}
			}
			continue
		}
		ok := knownRules[rule.Rule]
		if slices.Contains(structuralRules, rule.Rule) {
			ok = rule.Param == nil
			switch rule.Rule {
			case "keys":
				ok = ok && i > 0 && rules[i-1].Rule == "dive"
				inKeys = true
			case "endkeys":
				ok = ok && (inKeys || i == len(rules)-1) // the validator ignores it at the end
				inKeys = false
			}
		}
		if !ok {
			unknown = append(unknown, rule.Rule)
		}
	}
	return unknown
}

// ownRules returns the rules that apply to the value itself, which are the ones before "dive".
func ownRules(rules []ValidateRule) []ValidateRule {
	if i := slices.IndexFunc(rules, isRule("dive")); i >= 0 {
		return rules[:i]
	}
	return rules
}

// elementRules returns the rules that apply to the elements of a slice, array, or map.
func elementRules(rules []ValidateRule) []ValidateRule {
	i := slices.IndexFunc(rules, isRule("dive"))
	if i < 0 {
		return nil
	}
	rules = rules[i+1:]
	if len(rules) > 0 && rules[0].Rule == "keys" {
		rules = rules[slices.IndexFunc(rules, isRule("endkeys"))+1:]
	}
	return rules
}

func isRule(names ...string) func(ValidateRule) bool {
	return func(rule ValidateRule) bool { return slices.Contains(names, rule.Rule) }
}

var oneofParam = regexp.MustCompile(`'[^']*'|\S+`) // the same expression as in the validator

// oneofValues returns the values of a "oneof" rule that applies to the value itself.
func oneofValues(rules []ValidateRule) []string {
	own := ownRules(rules)
	i := slices.IndexFunc(own, isRule("oneof"))
	if i < 0 || own[i].Param == nil {
		return nil
	}
	var values []string
	for _, value := range oneofParam.FindAllString(*own[i].Param, -1) {
		if value = strings.ReplaceAll(value, "'", ""); !slices.Contains(values, value) {
			values = append(values, value)
		}
	}
	return values
}

// checkRules reports unknown rules in t and everything below it. It follows Go types instead of the
// IR, because the validator also reads fields that are not part of the JSON.
func (c *converter) checkRules(t types.Type, at site) {
	t = types.Unalias(t)
	if named, ok := t.(*types.Named); ok {
		id := c.typeID(named)
		if c.checked[id] || isNamed(named, "time", "Time") {
			return
		}
		c.checked[id] = true
	}
	switch u := t.Underlying().(type) {
	case *types.Pointer:
		c.checkRules(u.Elem(), at)
	case *types.Slice:
		c.checkRules(u.Elem(), at)
	case *types.Array:
		c.checkRules(u.Elem(), at)
	case *types.Map:
		c.checkRules(u.Key(), at)
		c.checkRules(u.Elem(), at)
	case *types.Struct:
		for i := range u.NumFields() {
			field := u.Field(i)
			tag := reflect.StructTag(u.Tag(i)).Get("validate")
			if tag == "-" || !field.Exported() && !field.Embedded() {
				continue
			}
			at := c.siteOf(field, at)
			for _, rule := range unknownRules(tag) {
				c.report(at, "error", "unknown-validate-rule",
					"Field "+field.Name()+" has the unknown or misplaced validate rule \""+rule+"\", which panics at runtime.",
					"Use a built-in rule of go-playground/validator, or check the value in a Validate() error method.")
			}
			c.checkRules(field.Type(), at)
		}
	}
}

// checkUploadRules reports rules of a *bridge.Upload or []*bridge.Upload that do not work there.
// Rules that do not exist at all are left to checkRules.
func (c *converter) checkUploadRules(v *types.Var, rules []ValidateRule, at site) {
	if len(rules) > 0 && rules[0].Rule == "-" {
		return
	}
	check := func(rules []ValidateRule, allowed []string, subject, hint string) {
		for _, rule := range rules {
			alternatives := rule.AnyOf
			if alternatives == nil {
				alternatives = []ValidateRule{rule}
			}
			for _, rule := range alternatives {
				known := knownRules[rule.Rule] || slices.Contains(structuralRules, rule.Rule)
				if known && !slices.Contains(allowed, rule.Rule) {
					c.report(at, "error", "unknown-validate-rule",
						"Field "+v.Name()+" has the validate rule \""+rule.Rule+"\", which does not work on "+subject+".", hint)
				}
			}
		}
	}
	const file, inMethod = "an uploaded file", "check the size or type of a file in a Validate() error method."
	if isUpload(v.Type()) {
		check(rules, uploadRules, file, "Use required or omitempty, and "+inMethod)
		return
	}
	own := ownRules(rules)
	// "unique" only works with the name of a field, because the files themselves are never equal.
	isUnique := func(rule ValidateRule) bool {
		return rule.Rule == "unique" && rule.Param != nil && slices.Contains([]string{"Filename", "ContentType", "Size"}, *rule.Param)
	}
	check(slices.DeleteFunc(slices.Clone(own), isUnique), uploadsRules, "a list of files", "Use a length rule such as max=5, and "+inMethod)
	if len(own) < len(rules) { // after "dive"
		check(rules[len(own)+1:], uploadRules, file, "Use only length rules before dive, and "+inMethod)
	}
}
