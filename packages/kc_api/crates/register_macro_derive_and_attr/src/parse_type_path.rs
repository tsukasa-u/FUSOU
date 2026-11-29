use std::fmt::Write as _;
use std::sync::LazyLock;

use proc_macro2::Span;
use quote::quote;
use regex::Regex;
use syn::{AngleBracketedGenericArguments, ParenthesizedGenericArguments};

static RE_VEC: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*Vec<\s*(.*)\s*>\s*$").expect("valid Vec regex"));
static RE_OPTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*Option<\s*(.*)\s*>\s*$").expect("valid Option regex"));
static RE_HASHMAP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*HashMap<\s*(.*)\s*,\s*(.*)\s*>\s*$").expect("valid HashMap regex")
});

pub fn parse(ty: &syn::Type) -> Result<String, syn::Error> {
    match ty {
        syn::Type::Path(type_path) => psrse_type_path(type_path),
        _ => Err(syn::Error::new_spanned(ty, "Only type path is supported")),
    }
}

pub fn psrse_type_path(ty: &syn::TypePath) -> Result<String, syn::Error> {
    if ty.qself.is_some() {
        return Err(syn::Error::new_spanned(ty, "Self type is not supported"));
    }

    if ty.path.leading_colon.is_some() {
        return Err(syn::Error::new_spanned(
            ty,
            "Absolute path is not supported",
        ));
    }

    let mut type_indent = String::new();
    if ty.path.segments.is_empty() {
        return Err(syn::Error::new_spanned(ty, "Empty path is not supported"));
    }

    for (i, path_segment) in ty.path.segments.iter().enumerate() {
        if i > 0 {
            type_indent.push(',');
        }

        let ident = &path_segment.ident;
        let args = &path_segment.arguments;
        match args {
            syn::PathArguments::None => {
                let _ = write!(type_indent, "{ident}");
            }
            syn::PathArguments::AngleBracketed(AngleBracketedGenericArguments {
                colon2_token,
                args,
                ..
            }) => {
                if let Some(path_seq) = colon2_token {
                    return Err(syn::Error::new_spanned(
                        path_seq,
                        "Colon2 is not supported",
                    ));
                }

                let _ = write!(type_indent, "{ident}<");

                if args.is_empty() {
                    return Err(syn::Error::new_spanned(
                        args,
                        "Empty arguments is not supported",
                    ));
                }

                for (j, arg) in args.iter().enumerate() {
                    if j > 0 {
                        type_indent.push(',');
                    }
                    match arg {
                        syn::GenericArgument::Lifetime(lifetime) => {
                            return Err(syn::Error::new_spanned(
                                lifetime,
                                "Lifetime is not supported",
                            ));
                        }
                        syn::GenericArgument::Type(inner_ty) => {
                            let s = parse(inner_ty)?;
                            type_indent.push_str(&s);
                        }
                        syn::GenericArgument::Const(constant) => {
                            return Err(syn::Error::new_spanned(
                                constant,
                                "Const is not supported",
                            ));
                        }
                        syn::GenericArgument::AssocType(assoc_type) => {
                            return Err(syn::Error::new_spanned(
                                assoc_type,
                                "AssocType is not supported",
                            ));
                        }
                        syn::GenericArgument::AssocConst(assoc_const) => {
                            return Err(syn::Error::new_spanned(
                                assoc_const,
                                "AssocConst is not supported",
                            ));
                        }
                        syn::GenericArgument::Constraint(constraint) => {
                            return Err(syn::Error::new_spanned(
                                constraint,
                                "Constraint is not supported",
                            ));
                        }
                        _ => {
                            return Err(syn::Error::new_spanned(arg, "Unknown argument"));
                        }
                    }
                }
                type_indent.push('>');
            }
            syn::PathArguments::Parenthesized(ParenthesizedGenericArguments { .. }) => {
                return Err(syn::Error::new_spanned(
                    args,
                    "Parenthesized is not supported",
                ));
            }
        }
    }

    Ok(type_indent)
}

pub fn expand_children(
    type_str: &str,
    num: i32,
    x: &proc_macro2::Ident,
    closure: &dyn Fn(&syn::Ident) -> proc_macro2::TokenStream,
) -> proc_macro2::TokenStream {
    if let Some(cap) = RE_VEC.captures(type_str) {
        let ty = cap.get(1).unwrap().as_str();
        let iter_num = proc_macro2::Ident::new(&format!("i{num}"), Span::call_site());
        let res = expand_children(ty, num + 1, &iter_num, closure);
        quote! {
            for #iter_num in #x {
                #res
            }
        }
    } else if let Some(cap) = RE_OPTION.captures(type_str) {
        let ty = cap.get(1).unwrap().as_str();
        let iter_num = proc_macro2::Ident::new(&format!("i{num}"), Span::call_site());
        let res = expand_children(ty, num + 1, &iter_num, closure);
        quote! {
            if let Some(#iter_num) = #x {
                #res
            }
        }
    } else if let Some(cap) = RE_HASHMAP.captures(type_str) {
        let ty2 = cap.get(2).unwrap().as_str();
        let iter_num = proc_macro2::Ident::new(&format!("i{num}"), Span::call_site());
        let res = expand_children(ty2, num + 1, &iter_num, closure);
        quote! {
            for #iter_num in #x.values() {
                #res
            }
        }
    } else {
        closure(x)
    }
}

pub fn expand_children_from_self(
    type_str: &str,
    num: i32,
    x: &proc_macro2::Ident,
    closure: &dyn Fn(&syn::Ident) -> proc_macro2::TokenStream,
) -> proc_macro2::TokenStream {
    let ident_num = proc_macro2::Ident::new(&format!("i{num}"), Span::call_site());
    let res = expand_children(type_str, num, &ident_num, closure);
    quote! {
        let #ident_num = &self.#x;
        {
            #res
        }
    }
}
